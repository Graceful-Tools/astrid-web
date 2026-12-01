/**
 * POST /api/v1/users/me/access-tokens/:id/rotate — AWTD-1567.
 *
 * The visible way to replace a scoped (or unscoped) access token: same grant,
 * new secret, old one revoked. Rotation must never change what a token can do.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {
    constructor(msg = 'Unauthorized') { super(msg); this.name = 'UnauthorizedError' }
  }
  class ForbiddenError extends Error {
    constructor(msg = 'Forbidden') { super(msg); this.name = 'ForbiddenError' }
  }
  return {
    authenticateAPI: vi.fn(),
    requireScopes: vi.fn(),
    UnauthorizedError,
    ForbiddenError,
    getDeprecationWarning: vi.fn(() => null),
  }
})

const mockUserFindUnique = vi.hoisted(() => vi.fn())
const mockTokenFindFirst = vi.hoisted(() => vi.fn())
const mockTokenCreate = vi.hoisted(() => vi.fn())
const mockTokenUpdate = vi.hoisted(() => vi.fn())

vi.mock('@/lib/prisma', () => {
  const mCPToken = { findFirst: mockTokenFindFirst, create: mockTokenCreate, update: mockTokenUpdate }
  return {
    prisma: {
      user: { findUnique: mockUserFindUnique },
      mCPToken,
      $transaction: async (fn: (tx: unknown) => unknown) => fn({ mCPToken }),
    },
  }
})
vi.mock('@/lib/mcp-token', () => ({
  mcpTokenStorageFields: () => ({ token: 'hashed-token', tokenEncrypted: 'encrypted-token' }),
}))

import { POST } from '@/app/api/v1/users/me/access-tokens/[id]/rotate/route'
import { authenticateAPI } from '@/lib/api-auth-middleware'

const mockAuth = vi.mocked(authenticateAPI)
const user = { id: 'owner-id', email: 'jon@example.com', name: 'Jon', isAIAgent: false }
const session = { userId: 'owner-id', source: 'session' as const, scopes: ['*'], isAIAgent: false, user }

// Relative to now: a fixed date makes the fixture token expire, and this test fail, on a calendar day (ADEV-501 run, 2026-11-30).
const CREATED = new Date(Date.now() - 24 * 60 * 60 * 1000)
const oldToken = {
  id: 'tok-old',
  permissions: ['read'],
  scope: 'tasks:read comments:read',
  agentUserId: 'copilot-agent-id',
  agentMailbox: 'copilot',
  description: 'Reporter',
  expiresAt: new Date(CREATED.getTime() + 30 * 24 * 60 * 60 * 1000),
  createdAt: CREATED,
}

const rotate = (id = 'tok-old', body?: unknown) =>
  POST(
    new NextRequest(`http://localhost/api/v1/users/me/access-tokens/${id}/rotate`, {
      method: 'POST',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ id }) },
  )

describe('POST /api/v1/users/me/access-tokens/:id/rotate (AWTD-1567)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAuth.mockResolvedValue(session)
    mockUserFindUnique.mockResolvedValue({ mcpEnabled: true })
    mockTokenFindFirst.mockResolvedValue(oldToken)
    mockTokenCreate.mockImplementation(async ({ data }) => ({ id: 'tok-new', ...data, createdAt: new Date() }))
  })

  it('AWTD-1567: mints a replacement with the same grant and revokes the old token', async () => {
    const before = Date.now()
    const res = await rotate()
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      success: true, id: 'tok-new', replacedId: 'tok-old',
      permissions: ['read'], scopes: ['tasks:read', 'comments:read'], description: 'Reporter',
    })
    expect(body.token).toMatch(/^astrid_mcp_[a-f0-9]{64}$/)
    const data = mockTokenCreate.mock.calls[0][0].data
    expect(data).toMatchObject({
      userId: 'owner-id', listId: null, agentUserId: 'copilot-agent-id', agentMailbox: 'copilot',
      permissions: ['read'], scope: 'tasks:read comments:read', isActive: true,
    })
    // Same 30-day lifetime, counted from now.
    const lifetime = new Date(data.expiresAt).getTime() - before
    expect(lifetime).toBeGreaterThanOrEqual(30 * 24 * 60 * 60 * 1000 - 1000)
    expect(lifetime).toBeLessThanOrEqual(30 * 24 * 60 * 60 * 1000 + 5000)
    expect(mockTokenUpdate).toHaveBeenCalledWith({ where: { id: 'tok-old' }, data: { isActive: false } })
    expect(mockTokenFindFirst.mock.calls[0][0].where).toMatchObject({
      id: 'tok-old', userId: 'owner-id', listId: null, isActive: true,
    })
  })

  it('AWTD-1567: an unscoped token rotates to an unscoped token with no expiry', async () => {
    mockTokenFindFirst.mockResolvedValue({ ...oldToken, scope: null, expiresAt: null })
    const body = await (await rotate()).json()
    expect(body.scopes).toBeNull()
    expect(body.expiresAt).toBeNull()
    expect(mockTokenCreate.mock.calls[0][0].data).toMatchObject({ scope: null, expiresAt: null })
  })

  it('AWTD-1567: 404 for a token that is not the caller\'s, revoked, or list-level', async () => {
    mockTokenFindFirst.mockResolvedValue(null)
    const res = await rotate('tok-someone-else')
    expect(res.status).toBe(404)
    expect(mockTokenCreate).not.toHaveBeenCalled()
    expect(mockTokenUpdate).not.toHaveBeenCalled()
  })

  it('AWTD-1567: refuses a token caller — a leaked token must not rotate itself', async () => {
    mockAuth.mockResolvedValue({ ...session, source: 'legacy_mcp' as const })
    expect((await rotate()).status).toBe(403)
    mockAuth.mockResolvedValue({ ...session, source: 'oauth' as const, scopes: ['user:write'] })
    expect((await rotate()).status).toBe(403)
    expect(mockTokenCreate).not.toHaveBeenCalled()
  })

  it('ADEV-439: with an overlap the old token stays active until the window ends, scopes unchanged', async () => {
    const before = Date.now()
    const res = await rotate('tok-old', { overlapHours: 1 })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.scopes).toEqual(['tasks:read', 'comments:read'])
    expect(mockTokenCreate.mock.calls[0][0].data.scope).toBe('tasks:read comments:read')
    const update = mockTokenUpdate.mock.calls[0][0]
    expect(update.where).toEqual({ id: 'tok-old' })
    expect(update.data.isActive).toBeUndefined()
    const end = new Date(update.data.expiresAt).getTime()
    expect(end).toBeGreaterThanOrEqual(before + 3_600_000 - 1000)
    expect(end).toBeLessThanOrEqual(before + 3_600_000 + 5000)
    expect(body.replacedExpiresAt).toBe(new Date(end).toISOString())
  })

  it('ADEV-439: an overlap never extends an old token past its own expiry', async () => {
    const soon = new Date(Date.now() + 10 * 60_000)
    mockTokenFindFirst.mockResolvedValue({ ...oldToken, expiresAt: soon })
    await rotate('tok-old', { overlapHours: 24 })
    expect(mockTokenUpdate.mock.calls[0][0].data.expiresAt).toEqual(soon)
  })

  it('ADEV-439: overlapHours 0 revokes the old token now', async () => {
    const body = await (await rotate('tok-old', { overlapHours: 0 })).json()
    expect(body.replacedExpiresAt).toBeNull()
    expect(mockTokenUpdate).toHaveBeenCalledWith({ where: { id: 'tok-old' }, data: { isActive: false } })
  })

  it('ADEV-439: rejects a bad overlap before touching anything', async () => {
    expect((await rotate('tok-old', { overlapHours: -1 })).status).toBe(400)
    expect((await rotate('tok-old', { overlapHours: 'soon' })).status).toBe(400)
    expect((await rotate('tok-old', { overlapHours: 99999 })).status).toBe(400)
    expect(mockTokenCreate).not.toHaveBeenCalled()
  })

  it('AWTD-1567: 403 when MCP access is disabled for the account', async () => {
    mockUserFindUnique.mockResolvedValue({ mcpEnabled: false })
    expect((await rotate()).status).toBe(403)
    expect(mockTokenCreate).not.toHaveBeenCalled()
  })
})
