// @vitest-environment node
/**
 * ADEV-1721. Prisma 7 dropped a filter whose value was `undefined`, so a request that left an id
 * out was answered from some other row instead of being refused.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const db = vi.hoisted(() => ({
  externalListLink: { findFirst: vi.fn(), update: vi.fn() },
  mCPToken: { findFirst: vi.fn() },
}))

vi.mock('@/lib/prisma', () => ({ prisma: db }))
vi.mock('@/lib/api-auth-middleware', () => ({
  authenticateAPI: vi.fn(async () => ({
    userId: 'user-1',
    source: 'oauth',
    scopes: ['tasks:write'],
    isAIAgent: false,
    user: { id: 'user-1', email: 'jon@example.com', name: 'Jon', isAIAgent: false },
  })),
  requireScopes: vi.fn(),
  requireTaskAccess: vi.fn(),
  UnauthorizedError: class extends Error {},
  ForbiddenError: class extends Error {},
}))

beforeEach(() => {
  vi.clearAllMocks()
  db.externalListLink.findFirst.mockResolvedValue({ id: 'some-other-link', userId: 'user-1', cursor: 'old' })
})

describe('committing a sync cursor without saying which link (ADEV-1721)', () => {
  it.each([
    ['github', () => import('@/app/api/v1/sync/github/issues/route')],
    ['google', () => import('@/app/api/v1/sync/google/tasks/route')],
  ])('%s: is refused, and moves no link', async (_provider, load) => {
    const { POST } = await load()
    const response = await POST(
      new NextRequest('http://localhost/api/v1/sync', {
        method: 'POST',
        body: JSON.stringify({ action: 'commitCursor', cursor: 'new' }),
      }),
      {} as never,
    )

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ error: 'linkId required' })
    expect(db.externalListLink.findFirst).not.toHaveBeenCalled()
    expect(db.externalListLink.update).not.toHaveBeenCalled()
  })
})

describe('the token-based MCP server (ADEV-1721)', () => {
  it('refuses a call that names no list, instead of reading tasks on every list', async () => {
    const loaded = (await import('@/mcp/access-token-validator')) as unknown as {
      validateAccessToken?: (token: string, listId: unknown, permission: string) => Promise<unknown>
      default?: { validateAccessToken: (token: string, listId: unknown, permission: string) => Promise<unknown> }
    }
    const validate = loaded.validateAccessToken ?? loaded.default!.validateAccessToken

    await expect(validate('astrid_mcp_real', undefined, 'read')).rejects.toThrow('listId is required')
    expect(db.mCPToken.findFirst).not.toHaveBeenCalled()
  })
})
