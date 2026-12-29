/**
 * ADEV-1489 — a live update nobody waits for still finishes after the response.
 *
 * Vercel freezes a function once its response is sent. Many callers start
 * broadcastToUsers and do not await it, so the store-and-push could stall until
 * the instance served another request, and the update arrived 20 s late or more.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { RealtimeBus } from '@/lib/realtime/bus'

const after = vi.hoisted(() => vi.fn())
vi.mock('next/server', () => ({ after }))

import { broadcastToUsers } from '@/lib/sse-utils'
import { setRealtimeBus } from '@/lib/realtime/bus'

const event = { type: 'task_updated', data: { taskId: 't1' } } as const

describe('broadcastToUsers outlives the response (ADEV-1489)', () => {
  let finishStoring: () => void
  let failStoring: (error: Error) => void
  const publish = vi.fn()

  /** Whether a promise has settled, once pending microtasks have run. */
  async function settled(promise: Promise<unknown>): Promise<boolean> {
    let done = false
    promise.then(() => { done = true }, () => { done = true })
    await new Promise(resolve => setImmediate(resolve))
    return done
  }

  beforeEach(() => {
    after.mockReset()
    publish.mockReset().mockImplementation(() => new Promise<void>((resolve, reject) => {
      finishStoring = resolve
      failStoring = reject
    }))
    setRealtimeBus({ publish } as unknown as RealtimeBus)
  })

  afterEach(() => setRealtimeBus(undefined))

  it('registers an un-awaited send with the platform until it is stored', async () => {
    void broadcastToUsers(['u1'], event)

    // Started already, not deferred until after the response.
    expect(publish).toHaveBeenCalledTimes(1)
    // Registered in the same tick, before a handler could return.
    expect(after).toHaveBeenCalledTimes(1)
    const keptAlive = after.mock.calls[0][0] as Promise<unknown>
    expect(keptAlive).toBeInstanceOf(Promise)

    expect(await settled(keptAlive)).toBe(false)
    finishStoring()
    expect(await settled(keptAlive)).toBe(true)
  })

  it('a caller that waits returns only once the event is stored', async () => {
    const sent = broadcastToUsers(['u1'], event)
    expect(await settled(sent)).toBe(false)
    finishStoring()
    expect(await settled(sent)).toBe(true)
  })

  it('still sends, and still waits, outside a request, where after() throws', async () => {
    after.mockImplementation(() => {
      throw new Error('`after` was called outside a request scope')
    })
    const sent = broadcastToUsers(['u1'], event)
    expect(publish).toHaveBeenCalledTimes(1)
    expect(await settled(sent)).toBe(false)
    finishStoring()
    await expect(sent).resolves.toBeUndefined()
  })

  it('a failed send reaches the caller that waits, not the platform', async () => {
    const sent = broadcastToUsers(['u1'], event)
    const keptAlive = after.mock.calls[0][0] as Promise<unknown>
    failStoring(new Error('store down'))
    await expect(sent).rejects.toThrow('store down')
    await expect(keptAlive).resolves.toBeUndefined()
  })
})
