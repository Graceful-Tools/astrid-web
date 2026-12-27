// @vitest-environment node
/**
 * Instant delivery beside the Upstash poll (ADEV-1293).
 *
 * Two bus instances over one in-memory Upstash, with PUBLISH routed to a
 * Redis-protocol server the real node-redis client subscribes to. The poll is
 * set to a minute wherever the point is that push delivered, and to
 * milliseconds wherever the point is that the poll did.
 *
 * With REALTIME_TEST_REDIS_URL (CI) the channel also runs against a real Redis.
 */
import net from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createClient } from 'redis'
import { createPushChannel, pushBackoffMs, pushRedisUrl } from '@/lib/realtime/push-channel'
import { createUpstashBus, type UpstashPushOptions } from '@/lib/realtime/upstash-bus'
import { DELIVERY_WINDOW_MS, DeliveryWindow } from '@/lib/realtime/delivery-window'
import { channelFor, encodeMember, newEnvelope, type RealtimeBus, type RealtimeEnvelope, type RealtimeEvent } from '@/lib/realtime/types'
import { FakeUpstashStore, createFakeUpstash } from './realtime/fake-upstash'
import { PubSubServer } from './realtime/pubsub-server'

const NEVER_POLLS = 60_000
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const ev = (id: string, type = 'task_updated'): RealtimeEvent => ({ type, data: { taskId: id } })
const ids = (got: RealtimeEnvelope[]) => got.map(e => (e.event.data as { taskId: string }).taskId)

async function until(what: string, predicate: () => boolean, ms = 3_000) {
  const deadline = Date.now() + ms
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting: ${what}`)
    await sleep(5)
  }
}

const cleanup: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn()
})

async function setup({ secure = false } = {}) {
  const server = await PubSubServer.start({ secure })
  cleanup.push(() => server.stop())
  const store = new FakeUpstashStore()
  store.onPublish = server.publish
  const flag = { enabledFor: async (userIds: string[]) => userIds }
  const push: UpstashPushOptions = {
    url: server.url,
    tlsCa: server.ca,
    backoffMs: () => 20,
    enabledFor: userIds => flag.enabledFor(userIds),
  }
  const bus = (pollMs: number, withPush = true): RealtimeBus => {
    const b = createUpstashBus({ client: createFakeUpstash(store), pollMs, push: withPush ? push : undefined })
    cleanup.push(() => b.close())
    return b
  }
  const listen = (b: RealtimeBus, userId: string) => {
    const got: RealtimeEnvelope[] = []
    return { got, off: b.subscribe(userId, e => got.push(e)) }
  }
  const pushed = (userId: string) => until(`${userId} subscribed`, () => server.subscribers(channelFor(userId)) === 1)
  return { server, store, flag, bus, listen, pushed }
}

describe('ADEV-1293: instant delivery on the Upstash bus', () => {
  it.each([['TCP', false], ['TLS', true]])('another instance hears a publish without waiting for a poll, over %s', async (_name, secure) => {
    const { bus, listen, pushed } = await setup({ secure })
    const { got } = listen(bus(NEVER_POLLS), 'u')
    await pushed('u')
    await bus(NEVER_POLLS).publish(['u'], ev('hello', 'comment_created'))
    await until('delivery', () => got.length === 1)
    expect(ids(got)).toEqual(['hello'])
  })

  it('carries ephemeral events between instances and never stores them', async () => {
    const { bus, listen, pushed, store } = await setup()
    const { got } = listen(bus(NEVER_POLLS), 'u')
    await pushed('u')
    const other = bus(NEVER_POLLS)
    await other.publish(['u'], ev('typing', 'agent_typing_start'), { persist: false })
    await until('delivery', () => got.length === 1)
    expect(await other.replaySince('u', 0)).toEqual([])
    expect(store.commands.map(([c]) => c)).not.toContain('zadd')
  })

  it('an event that arrives by push and again by poll is handed over once', async () => {
    const { bus, listen, pushed, store } = await setup()
    const { got } = listen(bus(20), 'u')
    await pushed('u')
    const other = bus(NEVER_POLLS)
    // Past the hub's prune threshold (64), so ids must outlive a prune.
    for (let i = 0; i < 80; i++) await other.publish(['u'], ev(`e${i}`))
    const polls = () => store.commands.filter(([c]) => c === 'zrange').length
    const before = polls()
    await until('later polls', () => polls() > before + 3)
    expect(ids(got)).toEqual(Array.from({ length: 80 }, (_, i) => `e${i}`))
  })

  it('during a rollout, an instance that does not publish live is still heard, by poll', async () => {
    const { bus, listen, pushed } = await setup()
    const { got } = listen(bus(20), 'u')
    await pushed('u')
    await bus(NEVER_POLLS, false).publish(['u'], ev('old-instance'))
    await until('delivery', () => got.length === 1)
  })

  it('refused connections fall back to the poll, and push takes over once accepted', async () => {
    const { server, bus, listen, pushed } = await setup()
    server.refuse = true
    const { got } = listen(bus(20), 'u')
    await until('retries', () => server.accepted >= 2)
    await bus(NEVER_POLLS).publish(['u'], ev('while-refused'))
    await until('poll delivery', () => got.length === 1)
    server.refuse = false
    await pushed('u')
  })

  it('resubscribes after a dropped connection and reads what was published meanwhile', async () => {
    const { server, bus, listen, pushed } = await setup()
    const { got } = listen(bus(NEVER_POLLS), 'u')
    await pushed('u')
    const other = bus(NEVER_POLLS)
    server.refuse = true
    server.dropAll()
    await other.publish(['u'], ev('while-down'))
    server.refuse = false
    await pushed('u')
    await until('catch-up', () => got.length === 1)
    await other.publish(['u'], ev('after'))
    await until('live again', () => got.length === 2)
    expect(ids(got)).toEqual(['while-down', 'after'])
  })

  it('opens one connection per instance with streams, none to publish, and closes it with the last stream', async () => {
    const { server, bus, listen, pushed } = await setup()
    const streaming = bus(NEVER_POLLS)
    const a = listen(streaming, 'a')
    const a2 = listen(streaming, 'a')
    const b = listen(streaming, 'b')
    await pushed('a')
    await pushed('b')
    await bus(NEVER_POLLS).publish(['a', 'b'], ev('x'))
    expect(server.accepted).toBe(1)

    a.off()
    await sleep(30)
    expect(server.subscribers(channelFor('a'))).toBe(1)
    a2.off()
    await until('a unsubscribed', () => server.subscribers(channelFor('a')) === 0)
    expect(server.connections).toBe(1)
    b.off()
    await until('closed', () => server.connections === 0)

    // A stream that comes back is pushed to again.
    const again = listen(streaming, 'a')
    await pushed('a')
    await bus(NEVER_POLLS).publish(['a'], ev('again'))
    await until('delivery', () => ids(again.got).includes('again'))
  })

  it('a stream reopened at once keeps its push', async () => {
    const { bus, listen, pushed } = await setup()
    const streaming = bus(NEVER_POLLS)
    listen(streaming, 'keeps-connection-open')
    const first = listen(streaming, 'u')
    await pushed('u')
    first.off()
    const second = listen(streaming, 'u')
    await sleep(50)
    await bus(NEVER_POLLS).publish(['u'], ev('x'))
    await until('delivery', () => second.got.length === 1)
  })

  it('applies per person: someone without the flag gets no connection, no PUBLISH, and the poll', async () => {
    const { server, store, flag, bus, listen, pushed } = await setup()
    flag.enabledFor = async userIds => userIds.filter(id => id === 'on')
    const off = listen(bus(20), 'off')
    await sleep(30)
    expect(server.accepted).toBe(0)
    listen(bus(NEVER_POLLS), 'on')
    await pushed('on')
    await bus(NEVER_POLLS).publish(['on', 'off'], ev('x'))
    await until('poll delivery', () => off.got.length === 1)
    expect(store.commands.filter(([c]) => c === 'publish')).toEqual([['publish', channelFor('on')]])
  })

  it('turning the flag off, or failing to read it, returns to polling with nothing lost', async () => {
    const { store, flag, bus, listen, pushed } = await setup()
    const { got } = listen(bus(20), 'u')
    await pushed('u')
    const other = bus(NEVER_POLLS)
    flag.enabledFor = async () => []
    await other.publish(['u'], ev('off'))
    flag.enabledFor = async () => { throw new Error('database down') }
    await other.publish(['u'], ev('unreadable'))
    await until('poll delivery', () => got.length === 2)
    expect(store.commands.map(([c]) => c)).not.toContain('publish')
  })
})

describe('ADEV-1293: which Redis it may use', () => {
  const rest = { UPSTASH_REDIS_REST_URL: 'https://db.upstash.io', UPSTASH_REDIS_REST_TOKEN: 't' }

  it('needs REDIS_URL beside the REST credentials', () => {
    expect(pushRedisUrl({})).toBeNull()
    expect(pushRedisUrl(rest)).toBeNull()
    expect(pushRedisUrl({ REDIS_URL: 'redis://localhost:6379' })).toBeNull()
    expect(pushRedisUrl({ ...rest, REDIS_URL: 'rediss://default:pw@db.upstash.io:6379' })).toBe('rediss://default:pw@db.upstash.io:6379')
  })

  it('refuses a different database, and a value that is not a URL', () => {
    expect(pushRedisUrl({ ...rest, REDIS_URL: 'rediss://default:pw@other.upstash.io:6379' })).toBeNull()
    expect(pushRedisUrl({ ...rest, REDIS_URL: 'not a url' })).toBeNull()
    expect(pushRedisUrl({ ...rest, REDIS_URL: 'https://db.upstash.io' })).toBeNull()
  })

  it('never sends the password to Upstash in clear', () => {
    expect(pushRedisUrl({ ...rest, REDIS_URL: 'redis://default:pw@db.upstash.io:6379' })).toBe('rediss://default:pw@db.upstash.io:6379')
  })

  it('backs off from a second to a minute, jittered', () => {
    expect(pushBackoffMs(0, () => 1)).toBe(1_000)
    expect(pushBackoffMs(0, () => 0)).toBe(500)
    expect(pushBackoffMs(50, () => 1)).toBe(60_000)
  })
})

describe('ADEV-1293: delivery times', () => {
  it('sums each path, flushes once a window, and starts again', () => {
    const w = new DeliveryWindow()
    const flush = vi.spyOn(w, 'flush')
    const now = Date.now()
    w.record('push', now - 40, now)
    w.record('push', now + 5, now) // a clock slightly ahead is not negative time
    w.record('poll', now - 9_000, now)
    expect(w.totals()).toEqual({ push: { count: 2, sumMs: 40, maxMs: 40 }, poll: { count: 1, sumMs: 9_000, maxMs: 9_000 } })
    w.flushIfDue(now)
    expect(flush).not.toHaveBeenCalled()
    w.flushIfDue(now + DELIVERY_WINDOW_MS + 1)
    expect(flush).toHaveBeenCalledOnce()
    expect(w.totals().push.count).toBe(0)
  })
})

const REAL = process.env.REALTIME_TEST_REDIS_URL
describe.runIf(Boolean(REAL))('ADEV-1293: the push channel against a real Redis', () => {
  it('subscribes, delivers, and resubscribes after the connection is cut', async () => {
    const admin = createClient({ url: REAL, RESP: 2 })
    admin.on('error', () => {})
    await admin.connect()
    cleanup.push(() => admin.destroy())
    const userId = `push-${process.pid}-${Date.now()}`
    const got: RealtimeEnvelope[] = []
    let subscribed = 0
    // Through a relay, so the test cuts only its own connection: other suites
    // share this server.
    const target = new URL(REAL!)
    const sockets = new Set<net.Socket>()
    const relay = net.createServer(socket => {
      const upstream = net.connect(Number(target.port || 6379), target.hostname)
      for (const s of [socket, upstream]) {
        sockets.add(s)
        s.on('error', () => {})
        s.on('close', () => { socket.destroy(); upstream.destroy() })
      }
      socket.pipe(upstream).pipe(socket)
    })
    await new Promise<void>(resolve => relay.listen(0, '127.0.0.1', resolve))
    cleanup.push(() => { relay.close() })
    const channel = createPushChannel({
      url: `redis://127.0.0.1:${(relay.address() as net.AddressInfo).port}`,
      backoffMs: () => 20,
      onEnvelope: (_u, e) => got.push(e),
      onSubscribed: () => { subscribed++ },
    })
    cleanup.push(() => channel.close())
    channel.add(userId)
    await until('subscribed', () => subscribed === 1)
    await admin.publish(channelFor(userId), encodeMember(newEnvelope(ev('one'))))
    await until('first', () => got.length === 1)

    for (const s of sockets) s.destroy()
    await until('resubscribed', () => subscribed === 2)
    await admin.publish(channelFor(userId), encodeMember(newEnvelope(ev('two'))))
    await until('second', () => got.length === 2)
  })
})
