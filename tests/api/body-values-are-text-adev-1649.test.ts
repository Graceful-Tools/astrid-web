/**
 * ADEV-1649: a value from a JSON body is text before it reaches a query.
 *
 * Real routes and the real middleware against the prisma mock, so "refused" means the
 * query was never made.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { row } from '../fixtures/prisma-rows'
import { mockGetServerSession, mockPrisma } from '../setup'
import { hashMCPToken } from '@/lib/mcp-token'
import { RATE_LIMITS } from '@/lib/rate-limiter'
import { checkShortcodeTargetAccess } from '@/lib/shortcode-target-access'

const session = vi.hoisted(() => ({ getUnifiedSession: vi.fn() }))
vi.mock('@/lib/session-utils', () => ({ getUnifiedSession: session.getUnifiedSession }))

import { POST as sync } from '@/app/api/mcp/sync/route'
import { DELETE as removeMember, PATCH as changeMember } from '@/app/api/lists/[id]/members/route'

const USER = { id: 'user-1', email: 'user@example.com', name: 'User', isAIAgent: false }
const TOKEN = 'astrid_mcp_' + 'a'.repeat(64)
const STORED = hashMCPToken(TOKEN)
const FILTERS = [{ not: '' }, { startsWith: 'a' }, ['a'], 1, true]

let scope: string | null

const request = (path: string, method: string, body: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

beforeEach(() => {
  scope = null
  mockGetServerSession.mockResolvedValue({ user: USER, expires: '2099-01-01' })
  session.getUnifiedSession.mockResolvedValue({ user: USER })
  mockPrisma.user.findUnique.mockReset().mockResolvedValue(row(USER))
  for (const model of [mockPrisma.task, mockPrisma.taskList]) {
    model.findFirst.mockReset().mockResolvedValue(null)
    model.findMany.mockReset().mockResolvedValue([])
  }
  // Answers as the database does: only for the hash the column holds.
  mockPrisma.mCPToken.findFirst.mockReset().mockImplementation((async (query: { where: { token: unknown } }) => {
    const wanted = query.where.token as string | { in?: string[] }
    const matches = typeof wanted === 'string' ? wanted === STORED : !wanted.in || wanted.in.includes(STORED)
    return matches ? row({ id: 'token-1', userId: USER.id, scope, user: { id: USER.id } }) : null
  }) as never)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('ADEV-1649: POST /api/mcp/sync', () => {
  const post = (accessToken: unknown) => sync(request('/api/mcp/sync', 'POST', { accessToken }))

  it.each(FILTERS)('refuses %j as the token without a lookup', async token => {
    expect((await post(token)).status).toBe(400)
    expect(mockPrisma.mCPToken.findFirst).not.toHaveBeenCalled()
  })

  it('refuses the stored hash', async () => {
    expect((await post(STORED)).status).toBe(401)
  })

  it('accepts a real token', async () => {
    expect((await post(TOKEN)).status).toBe(200)
  })

  it('refuses a token held to its scopes, as /api/mcp/operations does', async () => {
    vi.stubEnv('ASTRID_TOKEN_SCOPE_ENFORCEMENT', 'on')
    scope = 'tasks:read'
    expect((await post(TOKEN)).status).toBe(403)
    expect(mockPrisma.taskList.findMany).not.toHaveBeenCalled()
  })

  it('is rate limited before the lookup', async () => {
    vi.spyOn(RATE_LIMITS.MCP_OPERATIONS, 'checkRateLimitAsync').mockResolvedValue({
      allowed: false, remaining: 0, resetTime: Date.now() + 1000, total: 100,
    })
    expect((await post(TOKEN)).status).toBe(429)
    expect(mockPrisma.mCPToken.findFirst).not.toHaveBeenCalled()
  })
})

describe('ADEV-1649: a share link', () => {
  it.each(FILTERS)('refuses %j as the target', async target => {
    mockPrisma.taskList.findFirst.mockResolvedValue(row({ id: 'l1' }))
    expect(await checkShortcodeTargetAccess('list', target, USER.id)).toMatchObject({ ok: false, status: 400 })
  })
})

describe('ADEV-1649: /api/lists/:id/members', () => {
  const context = { params: Promise.resolve({ id: 'l1' }) } as never

  it.each([
    { memberId: { not: '' } },
    { email: { contains: '@' }, isInvitation: true },
  ])('refuses %j', async body => {
    const path = '/api/lists/l1/members'
    expect((await removeMember(request(path, 'DELETE', body), context)).status).toBe(400)
    expect((await changeMember(request(path, 'PATCH', { ...body, role: 'member' }), context)).status).toBe(400)
  })
})
