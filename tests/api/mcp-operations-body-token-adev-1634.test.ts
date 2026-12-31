/**
 * ADEV-1634: /api/mcp/operations checked one identity and ran as another. With a
 * session (or an access token in the header) AND an access token in the body, the
 * route authenticated the first while every handler acts as the owner of the second,
 * so a token held to `tasks:read` (AWTD-1567) could write.
 *
 * These run the REAL middleware and the REAL route against the prisma mock; only the
 * handlers are replaced, so "refused" means the operation was never dispatched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { row } from '../fixtures/prisma-rows'
import { mockGetServerSession, mockPrisma } from '../setup'

const dispatched = vi.hoisted(() => vi.fn())
vi.mock('@/app/api/mcp/operations/handlers', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>()
  return Object.fromEntries(
    Object.entries(actual).map(([name, value]) => [
      name,
      typeof value === 'function' && name !== 'redactArgsForLogging'
        ? async (...args: unknown[]) => {
            dispatched(name, ...args)
            return { success: true }
          }
        : value,
    ]),
  )
})

import { POST } from '@/app/api/mcp/operations/route'
import { mcpTokenLookup } from '@/lib/mcp-token'

const CALLER = { id: 'caller-1', email: 'caller@example.com', name: 'Caller', isAIAgent: false }
const OWNER = { id: 'owner-1', email: 'owner@example.com', name: 'Owner', isAIAgent: false }
const SCOPED = 'astrid_mcp_' + 'a'.repeat(64)
const UNSCOPED = 'astrid_mcp_' + 'b'.repeat(64)
const CALLERS = 'astrid_mcp_' + 'c'.repeat(64)

const TOKENS = [
  { token: SCOPED, user: OWNER, scope: 'tasks:read' },
  { token: UNSCOPED, user: OWNER, scope: null },
  { token: CALLERS, user: CALLER, scope: null },
]

const post = (args: object, headers: Record<string, string> = {}) =>
  POST(new NextRequest('http://localhost/api/mcp/operations', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ operation: 'create_task', args: { task: { title: 'x' }, ...args } }),
  }))

const ranAs = (token: string | undefined, userId: string) =>
  expect(dispatched).toHaveBeenCalledWith('createTask', token, [], { title: 'x' }, userId)

const signIn = () => mockGetServerSession.mockResolvedValue({ user: CALLER, expires: '2099-01-01' })

beforeEach(() => {
  vi.stubEnv('ASTRID_TOKEN_SCOPE_ENFORCEMENT', 'on')
  dispatched.mockClear()
  mockGetServerSession.mockResolvedValue(null)
  mockPrisma.user.findUnique.mockResolvedValue(row(CALLER))
  mockPrisma.mCPToken.findFirst.mockReset()
  mockPrisma.mCPToken.findFirst.mockImplementation((async (query: { where: { token: { in: string[] } } }) => {
    const found = TOKENS.find(({ token }) =>
      mcpTokenLookup(token).some(stored => query.where.token.in.includes(stored)))
    return found
      ? row({
          id: `row-${found.token.slice(-1)}`, userId: found.user.id, user: found.user, agentUser: null,
          agentMailbox: null, permissions: ['read', 'write'], scope: found.scope, lastUsedAt: new Date(),
        })
      : null
  }) as never)
})
afterEach(() => vi.unstubAllEnvs())

describe('ADEV-1634: a scoped access token in the body is held to its scopes', () => {
  it('beside a session', async () => {
    signIn()
    const res = await post({ accessToken: SCOPED })
    expect(res.status).toBe(403)
    expect((await res.json()).tokenScopes).toEqual(['tasks:read'])
    expect(dispatched).not.toHaveBeenCalled()
  })

  it('beside another access token in the header', async () => {
    const res = await post({ accessToken: SCOPED }, { 'x-mcp-access-token': CALLERS })
    expect(res.status).toBe(403)
    expect(dispatched).not.toHaveBeenCalled()
  })

  it('sent alone', async () => {
    expect((await post({ accessToken: SCOPED })).status).toBe(403)
    expect(dispatched).not.toHaveBeenCalled()
  })
})

describe('ADEV-1634: the identity checked is the identity the operation runs as', () => {
  it('an unscoped body token sent alone still works', async () => {
    expect((await post({ accessToken: UNSCOPED })).status).toBe(200)
    ranAs(UNSCOPED, OWNER.id)
  })

  it('an unscoped body token beside a session still runs as its owner', async () => {
    signIn()
    expect((await post({ accessToken: UNSCOPED })).status).toBe(200)
    ranAs(UNSCOPED, OWNER.id)
  })

  it('an unknown body token is refused, not swapped for the session', async () => {
    signIn()
    expect((await post({ accessToken: 'astrid_mcp_unknown' })).status).toBe(401)
    expect(dispatched).not.toHaveBeenCalled()
  })

  it.each([[undefined], ['  ']])('a session with no body token (%j) runs as itself', async accessToken => {
    signIn()
    expect((await post({ accessToken })).status).toBe(200)
    ranAs(accessToken, CALLER.id)
  })
})
