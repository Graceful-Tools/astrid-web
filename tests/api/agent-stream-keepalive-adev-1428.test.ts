/**
 * ADEV-1428: a stream that has not pinged for 90 seconds is dropped as dead (lib/sse-utils.ts). The
 * agent stream sent its keepalives without recording them, so a quiet one that was alive was
 * dropped too. The stream and the connection table are real; only the bus and sign-in are not.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const bus = vi.hoisted(() => ({ listening: 0 }))
vi.mock('@/lib/realtime/bus', () => ({
  getRealtimeBus: () => ({
    subscribe: () => {
      bus.listening++
      return () => { bus.listening-- }
    },
    replaySince: async () => [],
  }),
}))
vi.mock('@/lib/realtime/connection-census', () => ({ countConnection: () => () => undefined }))
vi.mock('@/lib/agent-protocol', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/agent-protocol')>()),
  authenticateAgentRequest: async () => ({ userId: 'agent-1', clientId: 'c-1', scopes: ['*'] }),
}))
vi.mock('@/lib/agent-rate-limiter', () => ({ AGENT_RATE_LIMITS: { SSE: { checkRateLimitAsync: async () => ({ allowed: true }) } } }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetModules() // the sweep starts when the module loads, so it has to load on the fake clock
  bus.listening = 0
})
afterEach(() => vi.useRealTimers())

const open = async () => {
  const { GET } = await import('@/app/api/v1/agent/events/route')
  const client = new AbortController()
  const response = await GET(new NextRequest('http://localhost/api/v1/agent/events', { signal: client.signal }))
  expect(response.status).toBe(200)
  return client
}

it('a quiet agent stream stays on the bus until its refresh, then leaves it', async () => {
  await open()
  await vi.advanceTimersByTimeAsync(280_000)
  expect(bus.listening).toBe(1)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(bus.listening).toBe(0)
})

it('and leaves it at once when the agent hangs up', async () => {
  const client = await open()
  client.abort()
  expect(bus.listening).toBe(0)
})
