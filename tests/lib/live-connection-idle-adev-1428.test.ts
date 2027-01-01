/**
 * ADEV-1428: a hidden or untouched page lets its live connection go, and comes back without
 * missing anything. The real manager against a scripted EventSource and a fake clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.unmock('@/lib/sse-manager')
vi.mock('next-auth/react', () => ({ getSession: async () => ({ user: { id: 'person-1' } }) }))

import { HIDDEN_CLOSE_SECS, UNTOUCHED_CLOSE_SECS } from '@/lib/realtime/idle-policy'

const MINUTE = 60_000
const HIDDEN_CLOSE_MS = HIDDEN_CLOSE_SECS * 1000
const UNTOUCHED_CLOSE_MS = UNTOUCHED_CLOSE_SECS * 1000

class Stream {
  static all: Stream[] = []
  static get open() { return Stream.all.filter(stream => !stream.closed) }
  static get last() { return Stream.all[Stream.all.length - 1] }
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  closed = false
  private ping: ReturnType<typeof setInterval>
  constructor(readonly url: string) {
    Stream.all.push(this)
    setTimeout(() => { if (!this.closed) this.onopen?.() }, 1)
    this.ping = setInterval(() => this.send({ type: 'ping' }), 15_000)
  }
  send(event: Record<string, unknown>) {
    if (!this.closed) this.onmessage?.({ data: JSON.stringify({ timestamp: new Date().toISOString(), ...event }) })
  }
  close() {
    this.closed = true
    clearInterval(this.ping)
  }
  get since() {
    const since = new URL(this.url, 'http://x').searchParams.get('since')
    return since === null ? null : Number(since)
  }
}

let hidden = false
function setHidden(value: boolean) {
  hidden = value
  document.dispatchEvent(new Event('visibilitychange'))
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const touch = () => window.dispatchEvent(new Event('pointerdown'))

let manager: typeof import('@/lib/sse-manager').SSEManager
let unsubscribe: () => void
let heard: string[]

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-01-01T12:00:00Z'))
  vi.stubGlobal('EventSource', Object.assign(Stream, { CLOSED: 2 }))
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  hidden = false
  Stream.all = []
  heard = []
  vi.resetModules()
  manager = (await import('@/lib/sse-manager')).SSEManager
  unsubscribe = manager.subscribe('task_updated', event => heard.push(event.data.id), 'test')
  await pass(10)
})
afterEach(() => {
  unsubscribe()
  Stream.all.forEach(stream => stream.close())
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('closing (ADEV-1428)', () => {
  it('closes the connection of a page hidden for five minutes, and opens no other', async () => {
    setHidden(true)
    await pass(HIDDEN_CLOSE_MS - 1000)
    expect(Stream.open).toHaveLength(1)
    await pass(2000)
    expect(Stream.open).toHaveLength(0)

    await pass(60 * MINUTE)
    window.dispatchEvent(new Event('online'))
    const late = manager.subscribe('task_updated', () => {}, 'mounted while away')
    await pass(MINUTE)
    expect(Stream.all).toHaveLength(1)
    late()
  })

  it('keeps it when the page is only hidden for a moment', async () => {
    setHidden(true)
    await pass(MINUTE)
    setHidden(false)
    await pass(HIDDEN_CLOSE_MS * 2)
    expect(Stream.all).toHaveLength(1)
  })

  it('closes a page left on screen untouched for 30 minutes, but not one in use', async () => {
    for (let i = 0; i < 4; i++) {
      await pass(UNTOUCHED_CLOSE_MS / 2)
      touch()
    }
    expect(Stream.open).toHaveLength(1)
    await pass(UNTOUCHED_CLOSE_MS + 1000)
    expect(Stream.open).toHaveLength(0)
  })

  it('stays closed when a retry was already waiting', async () => {
    setHidden(true)
    await pass(HIDDEN_CLOSE_MS - 1000)
    Stream.last.onerror?.({ target: {} })
    await pass(10 * MINUTE)
    expect(Stream.open).toHaveLength(0)
  })
})

describe('coming back (ADEV-1428)', () => {
  it.each([
    ['the page is shown', () => setHidden(true), () => setHidden(false)],
    ['the page is touched', () => {}, touch],
  ])('reconnects at once when %s', async (_name, leave, comeBack) => {
    leave()
    await pass(UNTOUCHED_CLOSE_MS + 1000)
    expect(Stream.open).toHaveLength(0)
    comeBack()
    await pass(10)
    expect(Stream.open).toHaveLength(1)
  })

  it('asks for everything since before it left, and tells listeners changes may be missing', async () => {
    const back = vi.fn()
    manager.onReconnection(back)
    await pass(MINUTE)
    setHidden(true)
    await pass(HIDDEN_CLOSE_MS + 1000)
    const closedBy = Date.now()
    await pass(3 * MINUTE)
    setHidden(false)
    await pass(10)

    expect(Stream.last.since).not.toBeNull()
    expect(Stream.last.since).toBeLessThan(closedBy)
    expect(back).toHaveBeenCalledWith({ planned: false })
  })
})

describe('nothing is skipped between connections (ADEV-1428)', () => {
  it('asks again from the same point when the connection drops before the missed changes arrived', async () => {
    await pass(MINUTE)
    Stream.last.onerror?.({ target: {} })
    await pass(4000)
    const first = Stream.last.since
    expect(first).not.toBeNull()

    Stream.last.send({ type: 'connected' })
    Stream.last.onerror?.({ target: {} })
    await pass(4000)
    expect(Stream.all).toHaveLength(3)
    expect(Stream.last.since).toBe(first)
  })

  it('reaches back past the last ping, which a change from another server can trail', async () => {
    await pass(5 * 15_000)
    const lastPing = Date.now()
    Stream.last.send({ type: 'reconnect' })
    await pass(200)
    expect(Stream.last.since).not.toBeNull()
    expect(Stream.last.since).toBeLessThanOrEqual(lastPing - 15_000)
  })

  // The server replays 15 minutes, asked for from 30 seconds before the last ping (ADEV-1678).
  it.each([
    [14, true],
    [14.75, false],
  ])('a planned refresh that took %d minutes, the computer asleep, is planned: %s', async (minutes, planned) => {
    const back = vi.fn()
    manager.onReconnection(back)
    await pass(4 * 15_000)
    Stream.last.send({ type: 'reconnect' })
    vi.setSystemTime(Date.now() + minutes * MINUTE)
    await pass(200)
    expect(back).toHaveBeenCalledWith({ planned })
  })

  it('hands a repeated change over once, and does not call the planned refresh an absence', async () => {
    const back = vi.fn()
    manager.onReconnection(back)
    await pass(MINUTE)
    const change = { type: 'task_updated', timestamp: new Date().toISOString(), data: { id: 't1', taskId: 't1' } }
    Stream.last.send(change)
    await pass(5000)
    Stream.last.send({ type: 'reconnect' })
    await pass(200)
    Stream.last.send(change)
    Stream.last.send({ ...change, timestamp: new Date().toISOString() })
    expect(heard).toEqual(['t1', 't1'])
    expect(back).toHaveBeenCalledWith({ planned: true })
  })
})
