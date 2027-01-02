/**
 * ADEV-1711 — every list payload says what the list's default view is, beside the caller's own.
 *
 * Clear puts a person's filters back to the list's default and keeps their sort. Once their own
 * view is laid over the list's columns the default's values are gone, so the server sends them as
 * `listDefaultView`, or `null` when nobody set one.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    taskList: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    // For the live event, whose loader is still on Prisma 7.
    userListViewPreference: { findMany: vi.fn() },
    user: { findMany: vi.fn(async () => []), findUnique: vi.fn() },
    task: { groupBy: vi.fn(async () => []), findMany: vi.fn(async () => []) },
    $transaction: vi.fn(),
  },
}))

vi.mock('@/lib/redis', () => ({
  RedisCache: {
    keys: { userLists: (id: string) => `lists:${id}`, userListsV1: (id: string) => `lists:v1:${id}` },
    getOrSet: vi.fn(async (_key: string, producer: () => Promise<unknown>) => producer()),
    del: vi.fn(),
    invalidate: { userLists: vi.fn(), userListsAllVersions: vi.fn() },
  },
}))

vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => ({ user: { id: 'u1', email: 'u1@example.com', name: 'One' } })),
}))

vi.mock('@/lib/public-list-org-access', () => ({ getVisiblePublicWhere: vi.fn(async () => ({ privacy: 'PUBLIC' })) }))
vi.mock('@/lib/feature-flags', async importOriginal => ({
  ...(await importOriginal<object>()),
  arePublicListsEnabled: vi.fn(async () => true),
}))

vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {}
  class ForbiddenError extends Error {}
  return {
    authenticateAPI: vi.fn(), requireScopes: vi.fn(),
    UnauthorizedError, ForbiddenError, getDeprecationWarning: vi.fn(() => null),
  }
})

import { GET as legacyLists } from '@/app/api/lists/route'
import { GET as v1Lists } from '@/app/api/v1/lists/route'
import { GET as v1List, PUT as v1Put } from '@/app/api/v1/lists/[id]/route'
import { authenticateAPI } from '@/lib/api-auth-middleware'
import { listDefaultViewOf } from '@/lib/list-default-view'
import { loadV1ListsForViewers } from '@/lib/lists/v1-list-shape'
import { prisma } from '@/lib/prisma'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

const db = vi.mocked(prisma, true)

const DEFAULT = {
  sortBy: 'when',
  filterPriority: '3',
  filterAssignee: 'current_user',
  filterDueDate: null,
  filterCompletion: 'default',
  filterRepeating: null,
  filterAssignedBy: null,
  filterInLists: null,
}

const row = (view: Record<string, string | null>) => ({
  id: 'l1', name: 'Groceries', ownerId: 'u1', privacy: 'PRIVATE', listType: 'regular',
  owner: { id: 'u1', name: 'One', email: 'u1@example.com', image: null },
  listMembers: [], listInvites: [], _count: { tasks: 0 },
  createdAt: new Date(0), updatedAt: new Date(0),
  ...view,
})

const OWN = { userId: 'u1', listId: 'l1', sortBy: 'priority', filterPriority: '1', filterAssignee: null }

/** What the tests' one list looks like in the database, and the caller's own row, if any. */
function given(view: Record<string, string | null>, own: typeof OWN | null = null) {
  db.taskList.findMany.mockImplementation((async () => [row(view)]) as never)
  db.taskList.findFirst.mockImplementation((async () => row(view)) as never)
  db.taskList.findUnique.mockImplementation((async () => row(view)) as never)
  db.taskList.update.mockImplementation((async () => row(view)) as never)
  db.userListViewPreference.findMany.mockResolvedValue((own ? [own] : []) as never)
  prisma8.answer('UserListViewPreference.all', own ? [own] : [])
  prisma8.answer('UserListViewPreference.first', own)
}

const params = { params: Promise.resolve({ id: 'l1' }) }
const request = (path: string, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, body ? { method: 'PUT', body: JSON.stringify(body) } : undefined)

const payloads = {
  'GET /api/lists': async () => (await (await legacyLists(request('/api/lists'))).json()).lists[0],
  'GET /api/v1/lists': async () => (await (await v1Lists(request('/api/v1/lists'))).json()).lists[0],
  'GET /api/v1/lists/:id': async () => (await (await v1List(request('/api/v1/lists/l1'), params)).json()).list,
  'the live v1List': async () => (await loadV1ListsForViewers('l1', ['u1'])).get('u1') as never,
} satisfies Record<string, () => Promise<Record<string, unknown>>>

beforeEach(() => {
  vi.clearAllMocks()
  db.$transaction.mockImplementation(((run: (tx: unknown) => unknown) => run(prisma)) as never)
  vi.mocked(authenticateAPI).mockResolvedValue({
    userId: 'u1', source: 'session', scopes: ['*'], isAIAgent: false,
    user: { id: 'u1', email: 'u1@example.com', name: 'One', isAIAgent: false },
  } as never)
})

describe.each(Object.entries(payloads))('ADEV-1711: %s', (_name, read) => {
  it('sends the default to someone who follows it', async () => {
    given(DEFAULT)
    const list = await read()
    expect(list.followsDefaultView).toBe(true)
    expect(list.listDefaultView).toEqual(DEFAULT)
  })

  it('sends the default, not their own values, to someone with their own view', async () => {
    given(DEFAULT, OWN)
    const list = await read()
    expect(list).toMatchObject({ followsDefaultView: false, sortBy: 'priority', filterPriority: '1' })
    expect(list.listDefaultView).toEqual(DEFAULT)
  })

  it('sends null for a list with no default, whoever reads it', async () => {
    given({ sortBy: 'auto' })
    expect((await read()).listDefaultView).toBeNull()
    given({ sortBy: 'auto' }, OWN)
    expect((await read()).listDefaultView).toBeNull()
  })
})

describe('ADEV-1711: PUT /api/v1/lists/:id', () => {
  it('answers with the default, and a client sending it back does not write it', async () => {
    given(DEFAULT, OWN)
    const list = (await (await v1Put(request('/api/v1/lists/l1', { name: 'Food', listDefaultView: { sortBy: 'manual' } }), params)).json()).list

    expect(list.listDefaultView).toEqual(DEFAULT)
    expect(db.taskList.update.mock.calls[0][0].data).toEqual({ name: 'Food' })
    expect(prisma8.calls('UserListViewPreference.deleteAndCount')).toEqual([])
  })
})

describe('ADEV-1711: listDefaultViewOf', () => {
  it('reads "not filtering" values, a missing column and a retired sort as no default', () => {
    expect(listDefaultViewOf({})).toBeNull()
    expect(listDefaultViewOf({ sortBy: 'completed' })).toBeNull()
    expect(listDefaultViewOf({
      sortBy: 'auto', filterPriority: 'all', filterAssignee: '', filterCompletion: 'default', filterInLists: 'dont_filter',
    })).toBeNull()
  })

  it('a sort alone, or one filter alone, is a default', () => {
    expect(listDefaultViewOf({ sortBy: 'manual' })).toMatchObject({ sortBy: 'manual', filterPriority: null })
    expect(listDefaultViewOf({ filterCompletion: 'all' })).toMatchObject({ sortBy: null, filterCompletion: 'all' })
  })
})
