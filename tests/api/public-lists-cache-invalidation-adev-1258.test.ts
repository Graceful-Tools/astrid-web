/**
 * ADEV-1258: GET /api/lists/public caches pages under `public_lists:…`, and only a legacy
 * create cleared them. A list made private, or deleted, stayed in other people's page until
 * the TTL ran out. These tests cache a page, write, and read again.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

// A real get-or-set / delete-by-prefix cache, so the assertion is about what the next read returns.
const store = vi.hoisted(() => new Map<string, unknown>())
const publicLists = vi.hoisted(() => ({ rows: [] as Array<{ id: string }> }))

vi.mock('@/lib/redis', () => ({
  RedisCache: {
    keys: { userLists: (id: string) => `lists:user:${id}`, userListsV1: (id: string) => `lists:user:${id}:v1` },
    del: vi.fn(async () => {}),
    getOrSet: vi.fn(async (key: string, producer: () => Promise<unknown>) => {
      if (store.has(key)) return store.get(key)
      const value = await producer()
      store.set(key, value)
      return value
    }),
    delPattern: vi.fn(async (pattern: string) => {
      const prefix = pattern.replace(/\*$/, '')
      for (const key of [...store.keys()]) if (key.startsWith(prefix)) store.delete(key)
    }),
    invalidate: { userLists: vi.fn(), userListsAllVersions: vi.fn(async () => {}) },
  },
}))

vi.mock('@/lib/session-utils', () => ({ getUnifiedSession: vi.fn(async () => ({ user: { id: 'viewer' } })) }))
vi.mock('@/lib/feature-flags', () => ({ arePublicListsEnabled: vi.fn(async () => true) }))
vi.mock('@/lib/public-list-org-access', () => ({ getUserInstallationIds: vi.fn(async () => []) }))
vi.mock('@/lib/copy-utils', () => ({
  getPopularPublicLists: vi.fn(async () => [...publicLists.rows]),
  getRecentPublicLists: vi.fn(async () => [...publicLists.rows]),
  searchPublicLists: vi.fn(async () => [...publicLists.rows]),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    taskList: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
    project: { findMany: vi.fn(async () => []) },
    user: { findMany: vi.fn(async () => []) },
    listActivity: { create: vi.fn() },
    activityLog: { create: vi.fn() },
    deletionLog: { create: vi.fn() },
    externalListLink: { findMany: vi.fn(async () => []) },
    listViewPreference: { findUnique: vi.fn(async () => null), findMany: vi.fn(async () => []), upsert: vi.fn() },
    task: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []), groupBy: vi.fn(async () => []) },
    $transaction: vi.fn(async (fn: unknown) => (typeof fn === 'function' ? (fn as (c: unknown) => unknown)(await import('@/lib/prisma').then(m => m.prisma)) : fn)),
  },
}))
vi.mock('@/lib/images/update-list-image', () => ({
  ListImageClaimError: class extends Error {},
  updateListWithImageOwnership: vi.fn(async ({ update }: { update: (c: unknown) => unknown }) =>
    update((await import('@/lib/prisma')).prisma)),
  deleteListWithImageRelease: vi.fn(async (_id: string, del: (c: unknown) => unknown) =>
    del((await import('@/lib/prisma')).prisma)),
}))
vi.mock('@/lib/default-assignee', () => ({ resolveDefaultAssignees: vi.fn(async () => new Map()) }))
vi.mock('@/lib/backends/list-wire', () => ({ loadListBackendInfo: vi.fn(async () => new Map()) }))
vi.mock('@/lib/lists/v1-list-shape', () => ({ V1_LIST_READ_INCLUDE: {}, shapeV1List: (l: unknown) => l }))
vi.mock('@/lib/favorites', () => ({ hydrateSingleListFavorite: vi.fn(), toggleFavorite: vi.fn() }))
vi.mock('@/lib/analytics-events', () => ({ trackEventFromRequest: vi.fn(), AnalyticsEventType: {} }))
vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {}
  class ForbiddenError extends Error {}
  return {
    authenticateAPI: vi.fn(), requireScopes: vi.fn(),
    UnauthorizedError, ForbiddenError, getDeprecationWarning: vi.fn(() => null),
  }
})

import { GET as publicGET } from '@/app/api/lists/public/route'
import { PUT, DELETE } from '@/app/api/v1/lists/[id]/route'
import { invalidatePublicListsCache } from '@/lib/public-lists-cache'
import { RedisCache } from '@/lib/redis'
import { prisma } from '@/lib/prisma'
import { authenticateAPI } from '@/lib/api-auth-middleware'

const mockPrisma = vi.mocked(prisma, true)

const listRow = {
  id: 'l1', ownerId: 'owner', name: 'Open list', privacy: 'PUBLIC', projectId: null, imageUrl: null,
  owner: { id: 'owner', name: 'O', email: 'o@e.com', image: null },
  listMembers: [], listInvites: [], defaultAssigneeId: null,
  createdAt: new Date(0), updatedAt: new Date(0),
}
const ctx = { params: Promise.resolve({ id: 'l1' }) }

async function readPublicPage() {
  const res = await publicGET(new NextRequest('http://localhost/api/lists/public'))
  return (await res.json()).lists as Array<{ id: string }>
}

beforeEach(() => {
  vi.clearAllMocks()
  store.clear()
  publicLists.rows = [{ id: 'l1' }]
  vi.mocked(authenticateAPI).mockResolvedValue({ userId: 'owner', source: 'session', scopes: ['*'], clientId: null } as never)
  mockPrisma.taskList.findFirst.mockResolvedValue(listRow as never)
  mockPrisma.taskList.findUnique.mockResolvedValue(listRow as never)
  mockPrisma.taskList.update.mockResolvedValue({ ...listRow, privacy: 'PRIVATE' } as never)
  mockPrisma.taskList.delete.mockResolvedValue(listRow as never)
})

describe('ADEV-1258 public-lists cache', () => {
  it('a list made private is gone from the next public page', async () => {
    expect(await readPublicPage()).toEqual([{ id: 'l1' }])

    publicLists.rows = [] // what the database now answers
    const res = await PUT(
      new NextRequest('http://localhost/api/v1/lists/l1', {
        method: 'PUT',
        body: JSON.stringify({ privacy: 'PRIVATE' }),
        headers: { 'Content-Type': 'application/json' },
      }),
      ctx as never,
    )
    expect(res.status).toBe(200)

    expect(await readPublicPage()).toEqual([])
  })

  it('a deleted public list is gone from the next public page', async () => {
    expect(await readPublicPage()).toEqual([{ id: 'l1' }])

    publicLists.rows = []
    const res = await DELETE(new NextRequest('http://localhost/api/v1/lists/l1', { method: 'DELETE' }), ctx as never)
    expect(res.status).toBe(200)

    expect(await readPublicPage()).toEqual([])
  })

  it('a write that touches no public list leaves the cache alone', async () => {
    await invalidatePublicListsCache('PRIVATE', 'SHARED')
    await invalidatePublicListsCache(null, 'PRIVATE')
    await invalidatePublicListsCache('SHARED', null)
    expect(RedisCache.delPattern).not.toHaveBeenCalled()
  })

  it('clears for a create, a delete, or either side of a privacy change', async () => {
    await invalidatePublicListsCache(null, 'PUBLIC')
    await invalidatePublicListsCache('PUBLIC', null)
    await invalidatePublicListsCache('PUBLIC', 'PRIVATE')
    await invalidatePublicListsCache('PRIVATE', 'PUBLIC')
    expect(RedisCache.delPattern).toHaveBeenCalledTimes(4)
    expect(RedisCache.delPattern).toHaveBeenCalledWith('public_lists:*')
  })

  it('a cache outage does not fail the write', async () => {
    vi.mocked(RedisCache.delPattern).mockRejectedValueOnce(new Error('redis down'))
    await expect(invalidatePublicListsCache('PUBLIC', 'PRIVATE')).resolves.toBeUndefined()
  })
})
