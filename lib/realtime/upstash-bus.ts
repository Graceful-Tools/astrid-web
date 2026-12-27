/**
 * RealtimeBus over Upstash REST — astrid.cc's transport, and the default
 * (AWTD-1459). The only module besides lib/redis.ts allowed to import
 * `@upstash/redis` (eslint.config.mjs).
 *
 * Upstash REST has no SUBSCRIBE, so cross-instance delivery is a poll of the
 * user's sorted set. What changed from the pre-bus lib/sse-utils.ts:
 *
 *  - THE RACE. A local delivery used to set `lastEventCheck = Date.now()`, so an
 *    event another instance wrote just before fell below the next poll's lower
 *    bound and was lost. The cursor now moves ONLY after a successful poll, and
 *    only to the highest score the server returned; a local delivery never
 *    touches it. Each poll also reads LOOKBACK_MS behind the cursor, which
 *    covers a slow ZADD or a small clock difference between instances. Events
 *    seen twice are dropped by ListenerHub, per subscriber, by id.
 *  - One poll per USER per instance, not one per connection.
 *  - A publish is ONE pipelined round trip for all recipients, not three
 *    awaited calls per recipient.
 *
 * INSTANT DELIVERY (ADEV-1293). With `push`, a publish also sends PUBLISH in the
 * same round trip, and an instance with streams open hears it over one TCP
 * connection (./push-channel.ts). The poll runs unchanged underneath, so push
 * can be off, unreachable or missing on an older instance and nothing is lost.
 *
 * Without Upstash credentials (development) it degrades exactly as before:
 * local delivery plus an in-memory replay store, no cross-instance delivery.
 */

import { Redis } from '@upstash/redis'
import { createLogger } from '@/lib/logger'
import { DeliveryWindow } from './delivery-window'
import { ListenerHub, MemoryEventStore, type HubListener } from './hub'
import { createPushChannel, type PushChannelOptions } from './push-channel'
import {
  EVENT_TTL_SECONDS,
  channelFor,
  decodeMember,
  encodeMember,
  eventsKey,
  newEnvelope,
  type PublishOptions,
  type RealtimeBus,
  type RealtimeEnvelope,
  type RealtimeEvent,
  type RealtimeListener,
  type SubscribeOptions,
} from './types'

const log = createLogger('realtime-upstash')

/** The slice of the Upstash client this bus uses, so a test can hand in a fake. */
export interface UpstashPipelineLike {
  zadd(key: string, entry: { score: number; member: string }): UpstashPipelineLike
  zremrangebyscore(key: string, min: number, max: number): UpstashPipelineLike
  expire(key: string, seconds: number): UpstashPipelineLike
  publish(channel: string, message: string): UpstashPipelineLike
  exec(): Promise<unknown[]>
}
export interface UpstashLike {
  pipeline(): UpstashPipelineLike
  zrange(key: string, min: string | number, max: string | number, opts: { byScore: true }): Promise<unknown[]>
}

export interface UpstashPushOptions extends Pick<PushChannelOptions, 'url' | 'tlsCa' | 'backoffMs'> {
  /**
   * Which of these users have instant delivery (the feature flag). Asked per
   * publish and per new stream, never on a timer: an idle stream must not keep
   * the database awake. So a flag change stops publishes within the flag cache's
   * 30 s, and closes connections as streams end (at most 5 minutes).
   */
  enabledFor(userIds: string[]): Promise<string[]>
}

export interface UpstashBusOptions {
  /** `undefined` reads UPSTASH_REDIS_REST_URL/TOKEN; `null` forces memory mode. */
  client?: UpstashLike | null
  /** Poll interval when no subscriber asks for less. The SSE ping cadence. */
  pollMs?: number
  /** How far behind the cursor each poll reads. */
  lookbackMs?: number
  /** Instant delivery beside the poll. Absent: poll only. */
  push?: UpstashPushOptions
}

export const DEFAULT_POLL_MS = 15_000
export const DEFAULT_LOOKBACK_MS = 30_000

function clientFromEnv(): UpstashLike | null {
  const url = process.env.UPSTASH_REDIS_REST_URL
  const token = process.env.UPSTASH_REDIS_REST_TOKEN
  if (!url || !token) return null
  return new Redis({ url, token }) as unknown as UpstashLike
}

interface UserPoller {
  /** Highest score the server has returned for this user. Never moved by a local publish. */
  cursor: number
  /** An event from before this is a replay, not a measure of delivery time. */
  readonly openedAt: number
  intervalMs: number
  timer: ReturnType<typeof setInterval> | null
  inFlight: boolean
}

export function createUpstashBus(options: UpstashBusOptions = {}): RealtimeBus {
  const client = options.client === undefined ? clientFromEnv() : options.client
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const lookbackMs = options.lookbackMs ?? DEFAULT_LOOKBACK_MS
  const pushOptions = client ? options.push : undefined
  // A pushed event does not move the poll's cursor, so any later poll can read
  // it again: remember its id for as long as the store can return it.
  const hub = new ListenerHub(pushOptions ? EVENT_TTL_SECONDS * 1000 : lookbackMs + pollMs)
  const memory = new MemoryEventStore()
  const pollers = new Map<string, UserPoller>()
  const deliveries = new DeliveryWindow()

  function deliver(path: 'push' | 'poll', userId: string, envelope: RealtimeEnvelope): void {
    const isNew = hub.deliverRemote(userId, envelope)
    if (isNew && envelope.ts >= (pollers.get(userId)?.openedAt ?? Infinity)) deliveries.record(path, envelope.ts)
  }

  const channel = pushOptions && createPushChannel({
    ...pushOptions,
    onEnvelope: (userId, envelope) => deliver('push', userId, envelope),
    onSubscribed: userId => { void poll(userId) },
  })

  /** Fails closed: an unanswered flag means the poll delivers, as without push. */
  async function pushEnabled(userIds: string[]): Promise<string[]> {
    if (!pushOptions) return []
    try {
      return await pushOptions.enabledFor(userIds)
    } catch (error) {
      log.warn({ err: error }, '[realtime] instant delivery flag lookup failed; polling')
      return []
    }
  }

  async function poll(userId: string): Promise<void> {
    const poller = pollers.get(userId)
    if (!poller || poller.inFlight || !client) return
    poller.inFlight = true
    try {
      const members = await client.zrange(eventsKey(userId), poller.cursor - lookbackMs, '+inf', { byScore: true })
      const envelopes = members.map(decodeMember).filter((e): e is RealtimeEnvelope => e !== null)
      envelopes.sort((a, b) => a.ts - b.ts)
      let max = poller.cursor
      for (const envelope of envelopes) {
        deliver('poll', userId, envelope)
        if (envelope.ts > max) max = envelope.ts
      }
      // Advance only now, after the server answered, and only to what it holds.
      if (pollers.get(userId) === poller) poller.cursor = max
    } catch (error) {
      // Cursor stays put: the next poll re-reads the same window.
      log.error({ err: error }, '[realtime] Upstash poll failed')
    } finally {
      poller.inFlight = false
      deliveries.flushIfDue()
    }
  }

  function desiredInterval(userId: string): number {
    let interval = pollMs
    for (const l of hub.listeners(userId)) {
      if (l.maxLatencyMs && l.maxLatencyMs > 0 && l.maxLatencyMs < interval) interval = l.maxLatencyMs
    }
    return interval
  }

  function schedule(userId: string): void {
    if (!client) return
    let poller = pollers.get(userId)
    if (!poller) {
      const now = Date.now()
      poller = { cursor: now, openedAt: now, intervalMs: 0, timer: null, inFlight: false }
      pollers.set(userId, poller)
    }
    const interval = desiredInterval(userId)
    if (poller.timer && poller.intervalMs === interval) return
    if (poller.timer) clearInterval(poller.timer)
    poller.intervalMs = interval
    poller.timer = setInterval(() => { void poll(userId) }, interval)
  }

  function stop(userId: string): void {
    const poller = pollers.get(userId)
    if (poller?.timer) clearInterval(poller.timer)
    pollers.delete(userId)
    channel?.remove(userId)
    // The last stream here: the instance may be frozen next, so report now.
    if (pollers.size === 0) deliveries.flush()
  }

  async function replaySince(userId: string, sinceMs: number): Promise<RealtimeEnvelope[]> {
    if (client) {
      try {
        const members = await client.zrange(eventsKey(userId), `(${sinceMs}`, '+inf', { byScore: true })
        return members
          .map(decodeMember)
          .filter((e): e is RealtimeEnvelope => e !== null && e.ts > sinceMs)
          .sort((a, b) => a.ts - b.ts)
      } catch (error) {
        log.error({ err: error }, '[realtime] Upstash replay failed; using this instance\'s memory')
      }
    }
    return memory.since(userId, sinceMs)
  }

  return {
    kind: 'upstash',

    async publish(userIds: string[], event: RealtimeEvent, { persist = true }: PublishOptions = {}) {
      const envelope = newEnvelope(event)
      for (const userId of userIds) hub.deliverLocal(userId, envelope)
      if (userIds.length === 0 || (!persist && !pushOptions)) return

      if (!client) {
        for (const userId of userIds) memory.add(userId, envelope)
        return
      }
      const pushTo = await pushEnabled(userIds)
      if (!persist && pushTo.length === 0) return
      try {
        const member = encodeMember(envelope)
        const pipeline = client.pipeline()
        for (const userId of persist ? userIds : []) {
          const key = eventsKey(userId)
          pipeline
            .zadd(key, { score: envelope.ts, member })
            .zremrangebyscore(key, 0, envelope.ts - EVENT_TTL_SECONDS * 1000)
            .expire(key, EVENT_TTL_SECONDS)
        }
        // After the writes: whoever hears it can already read it back.
        for (const userId of pushTo) pipeline.publish(channelFor(userId), member)
        await pipeline.exec()
      } catch (error) {
        log.error({ err: error }, '[realtime] Upstash publish failed; kept in this instance\'s memory')
        if (persist) for (const userId of userIds) memory.add(userId, envelope)
      }
    },

    subscribe(userId: string, onEvent: RealtimeListener, { since, maxLatencyMs }: SubscribeOptions = {}) {
      const floor = since ?? Date.now() - 1
      const { listener } = hub.add(userId, onEvent, floor, maxLatencyMs)
      schedule(userId)
      if (channel) {
        void pushEnabled([userId]).then(enabled => {
          // The stream may have closed while the flag was looked up.
          if (enabled.includes(userId) && hub.listeners(userId).length > 0) channel.add(userId)
        }).catch(() => {
          // node-redis refused the URL. Its message can quote the URL, so it is not logged.
          log.error('[realtime] instant delivery could not start; polling')
        })
      }
      if (since !== undefined) replayInto(listener, since)
      return () => {
        if (!listener.active) return
        if (hub.remove(listener)) stop(userId)
        else schedule(userId)
      }
    },

    replaySince,

    async close() {
      for (const userId of Array.from(pollers.keys())) stop(userId)
      channel?.close()
    },
  }

  function replayInto(listener: HubListener, since: number): void {
    replaySince(listener.userId, since)
      .then(envelopes => envelopes.forEach(e => hub.deliverRemoteTo(listener, e)))
      .catch(error => log.error({ err: error }, '[realtime] replay failed'))
  }
}
