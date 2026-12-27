/**
 * How long events from OTHER instances take to reach this one, and by which
 * path (ADEV-1293). The before/after evidence for instant delivery.
 *
 * One `info` line per instance per minute, and none when idle, like the cache
 * metrics window in lib/redis.ts. Counts and sums rather than averages, so
 * lines from many instances can be added up.
 */

import { createLogger } from '@/lib/logger'

const log = createLogger('realtime-delivery')

export const DELIVERY_WINDOW_MS = 60_000

export type DeliveryPath = 'push' | 'poll'

const empty = () => ({ count: 0, sumMs: 0, maxMs: 0 })

export class DeliveryWindow {
  private paths = { push: empty(), poll: empty() }
  private startedAt = Date.now()

  record(path: DeliveryPath, publishedAt: number, now = Date.now()): void {
    // Clocks differ slightly between instances; a delivery is never early.
    const ms = Math.max(0, now - publishedAt)
    const p = this.paths[path]
    p.count++
    p.sumMs += ms
    p.maxMs = Math.max(p.maxMs, ms)
  }

  totals() {
    return this.paths
  }

  flushIfDue(now = Date.now()): void {
    if (now - this.startedAt >= DELIVERY_WINDOW_MS) this.flush(now)
  }

  flush(now = Date.now()): void {
    const { push, poll } = this.paths
    if (push.count + poll.count > 0) {
      log.info({ windowMs: now - this.startedAt, push, poll }, 'Realtime delivery window')
    }
    this.paths = { push: empty(), poll: empty() }
    this.startedAt = now
  }
}
