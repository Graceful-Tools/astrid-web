/**
 * ADEV-1627: /api/mcp/operations authenticated an OAuth token and never read its
 * scopes, so an app granted only `tasks:read` could add list members, delete
 * lists and change settings as the token's owner.
 *
 * These run the REAL middleware and the REAL route against the prisma mock; only
 * the handlers are replaced, so "allowed" means the operation was dispatched and
 * "refused" means it never was.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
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

import { GET, POST } from '@/app/api/mcp/operations/route'
import { OPERATION_SCOPES } from '@/app/api/mcp/operations/operation-scopes'
import { SCOPE_GROUPS } from '@/lib/oauth/oauth-scopes'

const OWNER = { id: 'owner-1', email: 'owner@example.com', name: 'Owner', isAIAgent: false }
const OAUTH = { authorization: 'Bearer astrid_oauth_test' }
const LEGACY = { 'x-mcp-access-token': 'astrid_mcp_' + 'a'.repeat(64) }

function oauthToken(scopes: string[]) {
  mockPrisma.oAuthToken.findFirst.mockResolvedValue(row({
    id: 'tok-1',
    clientId: 'client-1',
    userId: OWNER.id,
    scopes,
    expiresAt: new Date(Date.now() + 3_600_000),
    revokedAt: null,
    user: OWNER,
  }))
}

const post = (operation: string, args: object = {}, headers: Record<string, string> = OAUTH) =>
  POST(new NextRequest('http://localhost/api/mcp/operations', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ operation, args }),
  }))

beforeEach(() => {
  dispatched.mockClear()
  mockGetServerSession.mockResolvedValue(null)
  mockPrisma.oAuthToken.findFirst.mockReset()
  mockPrisma.oAuthToken.findFirst.mockResolvedValue(null)
  mockPrisma.mCPToken.findFirst.mockReset()
  mockPrisma.mCPToken.findFirst.mockResolvedValue(null)
  mockPrisma.user.findUnique.mockResolvedValue(row(OWNER))
})

describe('ADEV-1627: an OAuth token is held to its scopes', () => {
  it.each([
    ['add_list_member', 'lists:write'],
    ['update_list', 'lists:write'],
    ['delete_list', 'lists:write'],
    ['create_task', 'tasks:write'],
    ['delete_task', 'tasks:delete'],
    ['add_comment', 'comments:write'],
    ['update_user_settings', 'user:write'],
  ])('tasks:read cannot run %s', async (operation, missing) => {
    oauthToken(['tasks:read'])
    const res = await post(operation, { listId: 'list-1' })
    expect(res.status).toBe(403)
    expect((await res.json()).error).toContain(missing)
    expect(dispatched).not.toHaveBeenCalled()
  })

  it('tasks:read can read tasks, over POST and GET', async () => {
    oauthToken(['tasks:read'])
    expect((await post('get_user_tasks')).status).toBe(200)
    const res = await GET(new NextRequest(
      'http://localhost/api/mcp/operations?operation=get_user_tasks', { headers: OAUTH },
    ))
    expect(res.status).toBe(200)
    expect(dispatched).toHaveBeenCalledTimes(2)
  })

  it('gates a read outside its scopes too, over GET', async () => {
    oauthToken(['tasks:read'])
    const res = await GET(new NextRequest(
      'http://localhost/api/mcp/operations?operation=get_user_settings', { headers: OAUTH },
    ))
    expect(res.status).toBe(403)
    expect(dispatched).not.toHaveBeenCalled()
  })

  it('the matching scope is enough', async () => {
    oauthToken(['lists:write'])
    expect((await post('add_list_member', { listId: 'list-1' })).status).toBe(200)
  })

  it('lists:configure reaches create and update for its own fields only, as on v1', async () => {
    oauthToken(['lists:configure'])
    expect((await post('update_list', { listId: 'l', listUpdate: { name: 'New' } })).status).toBe(200)
    expect((await post('create_list', { list: { name: 'New' } })).status).toBe(200)
    dispatched.mockClear()
    expect((await post('update_list', { listId: 'l', listUpdate: { privacy: 'PUBLIC' } })).status).toBe(403)
    expect((await post('delete_list', { listId: 'l' })).status).toBe(403)
    expect(dispatched).not.toHaveBeenCalled()
  })

  it.each(['commit_changes', 'merge_pull_request', 'get_repository_file', 'deploy_to_staging', 'no_such_operation', 'toString'])(
    'no scope grants %s, so even the widest app is refused',
    async operation => {
      oauthToken([...SCOPE_GROUPS.mobile_app])
      expect((await post(operation)).status).toBe(403)
      expect(dispatched).not.toHaveBeenCalled()
    },
  )

  it('runs as the identity whose scopes were checked, not as an access token in the body', async () => {
    oauthToken(['tasks:read'])
    await post('get_user_tasks', { accessToken: 'astrid_mcp_somebody_else' })
    expect(dispatched).toHaveBeenCalledWith('getUserTasks', undefined, OWNER.id, undefined)
  })
})

describe('ADEV-1627: other callers are unchanged', () => {
  it('a session may write', async () => {
    mockGetServerSession.mockResolvedValue({ user: OWNER, expires: '2099-01-01' })
    expect((await post('add_list_member', { listId: 'l' }, {})).status).toBe(200)
  })

  it.each([['header', LEGACY, {}], ['body', {}, { accessToken: LEGACY['x-mcp-access-token'] }]])(
    'an unscoped access token in the %s may write',
    async (_where, headers, args) => {
      mockPrisma.mCPToken.findFirst.mockResolvedValue(row({
        id: 'mcp-1', userId: OWNER.id, user: OWNER, agentUser: null, agentMailbox: null,
        permissions: ['read', 'write'], scope: null, lastUsedAt: new Date(),
      }))
      const res = await post('add_list_member', { listId: 'l', ...args }, headers as Record<string, string>)
      expect(res.status).toBe(200)
      expect(dispatched).toHaveBeenCalledWith(
        'addListMember', (args as { accessToken?: string }).accessToken, 'l', undefined, undefined, OWNER.id,
      )
    },
  )
})

it('ADEV-1627: every operation the route dispatches states its scope', () => {
  const source = readFileSync(join(process.cwd(), 'app/api/mcp/operations/route.ts'), 'utf8')
  const operations = [...source.matchAll(/case '([a-z_]+)':/g)].map(match => match[1])
  expect(operations.length).toBeGreaterThan(30)
  expect([...OPERATION_SCOPES.keys()].sort()).toEqual(operations.sort())
})
