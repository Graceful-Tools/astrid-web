/**
 * @vitest-environment node
 *
 * ADEV-697 (rule 5 of ADEV-694): Jon shares a saved filter "priority 3, due today" with Ana.
 * Ana reading the tasks of that filter's list id must get only tasks CONNECTED to it, and no task
 * is ever connected to a saved filter, so she gets none of Jon's. The saved filter's own rule is
 * applied client-side to the tasks Ana can already see.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { mockPrisma } from '../setup'
import { GET } from '@/app/api/v1/tasks/route'
import { authenticateAPI, requireScopes } from '@/lib/api-auth-middleware'
import { BRAND } from '@/lib/brand/config'

vi.mock('@/lib/api-auth-middleware', () => ({
  authenticateAPI: vi.fn(),
  requireScopes: vi.fn(),
  UnauthorizedError: class extends Error {},
  ForbiddenError: class extends Error {},
  getDeprecationWarning: vi.fn(() => null),
}))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(authenticateAPI).mockResolvedValue({ userId: 'ana', source: 'oauth', scopes: ['tasks:read'] } as never)
  vi.mocked(requireScopes).mockImplementation(() => {})
  mockPrisma.task.findMany.mockResolvedValue([] as never)
  mockPrisma.task.count.mockResolvedValue(0 as never)
})

const get = (query: string) =>
  GET(new NextRequest(`https://${BRAND.domain}/api/v1/tasks${query}`) as never, undefined as never)
const where = () => mockPrisma.task.findMany.mock.calls.at(-1)?.[0]?.where

describe('GET /api/v1/tasks?listId=<saved filter> as a member (ADEV-697)', () => {
  it('reads only tasks connected to that list, never a creator-or-owner sweep of the filter owner', async () => {
    await get('?listId=saved-filter-1')

    const clause = where()
    expect(clause.lists.some.id).toBe('saved-filter-1')
    // Membership of the list is the only thing that can reach a task; the filter owner's tasks
    // are not named anywhere in the clause.
    expect(JSON.stringify(clause)).not.toContain('jon')
    expect(clause.OR).toBeUndefined()
  })

  it('asks about Ana, not about the filter owner, when it decides which lists she may read', async () => {
    await get('?listId=saved-filter-1')

    const json = JSON.stringify(where())
    expect(json).toContain('"ana"')
  })
})
