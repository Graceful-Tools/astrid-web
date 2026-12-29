/**
 * ADEV-1426: the server says which app holds a live connection open and for how long, without
 * storing who the person is. Opens the real stream routes against an in-memory Redis.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const m = vi.hoisted(() => ({
  hashes: new Map<string, Record<string, string>>(),
  available: true,
  requireAdmin: vi.fn(),
}))

vi.mock('@/lib/redis', () => ({
  isRedisAvailable: async () => m.available,
  getRedisClient: async () => ({
    hIncrBy: async (key: string, field: string, amount: number) => {
      const hash = m.hashes.get(key) ?? {}
      hash[field] = String(Number(hash[field] ?? 0) + amount)
      m.hashes.set(key, hash)
    },
    hGetAll: async (key: string) => m.hashes.get(key) ?? {},
    expire: async () => true,
  }),
}))
vi.mock('@/lib/session-utils', () => ({ getUnifiedSession: async () => ({ user: { id: 'person-1', email: 'p@example.com' } }) }))
vi.mock('@/lib/sse-utils', () => ({
  registerConnection: () => 'conn-1',
  removeConnection: vi.fn(),
  updateConnectionPing: vi.fn(),
  getMissedEvents: async () => [],
}))
vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {}
  class ForbiddenError extends Error {}
  return {
    authenticateAPI: async () => ({ userId: 'person-1', source: 'oauth', scopes: ['*'], isAIAgent: false, user: { id: 'person-1', email: 'p@example.com', name: 'P' } }),
    requireScopes: vi.fn(),
    getDeprecationWarning: vi.fn(() => null),
    UnauthorizedError,
    ForbiddenError,
  }
})
vi.mock('@/lib/agent-protocol', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/agent-protocol')>()),
  authenticateAgentRequest: async () => ({ userId: 'agent-1', clientId: 'c-1', scopes: ['*'] }),
}))
vi.mock('@/lib/agent-rate-limiter', () => ({ AGENT_RATE_LIMITS: { SSE: { checkRateLimitAsync: async () => ({ allowed: true }) } } }))
vi.mock('@/lib/admin-auth', () => {
  class AdminAuthError extends Error {}
  return { AdminAuthError, requireAdmin: m.requireAdmin }
})

import { GET as stream } from '@/app/api/sse/route'
import { GET as agentStream } from '@/app/api/v1/agent/events/route'
import { GET as report } from '@/app/api/admin/live-connections/route'
import { AdminAuthError } from '@/lib/admin-auth'
import type { ConnectionCensus } from '@/lib/realtime/connection-census'

/** Open a stream, keep it for `seconds`, and hang up. */
async function hold(open: typeof stream, path: string, headers: Record<string, string>, seconds: number) {
  const client = new AbortController()
  const response = await open(new NextRequest(`http://localhost${path}`, { headers, signal: client.signal }))
  expect(response.status).toBe(200)
  await vi.advanceTimersByTimeAsync(seconds * 1000)
  client.abort()
  await vi.advanceTimersByTimeAsync(0)
}

const read = async (query = '') => {
  const response = await report(new NextRequest(`http://localhost/api/admin/live-connections${query}`), undefined as never)
  return { status: response.status, body: (await response.json()) as ConnectionCensus }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-29T12:00:00Z'))
  m.hashes.clear()
  m.available = true
  m.requireAdmin.mockReset()
})
afterEach(() => vi.useRealTimers())

describe('who holds live connections open (ADEV-1426)', () => {
  it('splits held time by route and client, largest first', async () => {
    await hold(stream, '/api/v1/sse?clientId=abcdefgh1', { 'x-platform': 'windows-app' }, 200)
    await hold(stream, '/api/v1/sse', { 'x-platform': 'windows-app' }, 100)
    await hold(stream, '/api/v1/sse', {}, 50)
    await hold(stream, '/api/sse', { authorization: 'Bearer astrid_x', 'user-agent': 'node' }, 40)
    await hold(stream, '/api/sse', { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/140' }, 10)

    const { body } = await read()
    expect(body.rows.map(({ route, client, opened, heldSeconds }) => [route, client, opened, heldSeconds])).toEqual([
      ['/api/v1/sse', 'windows-app', 2, 300],
      ['/api/v1/sse', 'no-user-agent', 1, 50],
      ['/api/sse', 'node', 1, 40],
      ['/api/sse', 'web-desktop', 1, 10],
    ])
    expect(body.rows[0].share).toBe(0.75)
  })

  it('counts a stream nobody hung up on once, at the length the server held it', async () => {
    await hold(stream, '/api/v1/sse', { 'x-platform': 'android-app' }, 400)
    await hold(agentStream, '/api/v1/agent/events', { 'user-agent': 'node' }, 400)

    const { body } = await read()
    expect(body.rows).toHaveLength(2)
    for (const row of body.rows) expect(row).toMatchObject({ opened: 1, heldSeconds: 285 })
  })

  it('stores no user id, address or raw user agent', async () => {
    await hold(stream, '/api/sse', { 'user-agent': 'SomebodysLaptop/1.0', 'x-forwarded-for': '203.0.113.9' }, 5)

    const stored = JSON.stringify([...m.hashes])
    expect(stored).toContain('/api/sse|other|')
    for (const secret of ['person-1', 'SomebodysLaptop', '203.0.113.9']) expect(stored).not.toContain(secret)
  })

  it('adds up only the days asked for', async () => {
    await hold(stream, '/api/v1/sse', { 'x-platform': 'mac-app' }, 60)
    vi.setSystemTime(new Date('2026-12-31T12:00:00Z'))
    await hold(stream, '/api/v1/sse', { 'x-platform': 'mac-app' }, 60)

    expect((await read('?days=1')).body.rows[0].heldSeconds).toBe(60)
    expect((await read('?days=3')).body).toMatchObject({ from: '2026-12-29', to: '2026-12-31', rows: [{ heldSeconds: 120 }] })
  })

  it('still streams, and says it cannot count, without Redis', async () => {
    m.available = false
    await hold(stream, '/api/sse', {}, 5)
    expect((await read()).body).toMatchObject({ available: false, rows: [] })
  })

  it('is for admins only', async () => {
    m.requireAdmin.mockRejectedValue(new AdminAuthError('Admin access required'))
    expect((await read()).status).toBe(403)
  })
})
