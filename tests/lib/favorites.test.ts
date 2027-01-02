import { describe, it, expect, vi, beforeEach } from 'vitest'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

// Mock redis
vi.mock('@/lib/redis', () => ({
  RedisCache: {
    invalidate: {
      userLists: vi.fn().mockResolvedValue(undefined),
    },
  },
}))

import { toggleFavorite, hydrateListFavorites, hydrateSingleListFavorite } from '@/lib/favorites'

beforeEach(() => {
  vi.clearAllMocks()
  prisma8.reset()
  prisma8.answer('UserListFavorite.upsert', {})
  prisma8.answer('UserListFavorite.deleteAndCount', 1)
})

describe('toggleFavorite', () => {
  it('creates a UserListFavorite when favoriting', async () => {
    prisma8.answer('UserListFavorite.first', { favoriteOrder: 2 })

    await toggleFavorite('user-1', 'list-1', true)

    expect(prisma8.calls('UserListFavorite.first')).toEqual([expect.objectContaining({
      where: [{ userId: 'user-1' }],
      orderBy: [{ favoriteOrder: { desc: true } }],
      select: ['favoriteOrder'],
    })])
    expect(prisma8.calls('UserListFavorite.upsert').map(call => call.args)).toEqual([[{
      conflictOn: ['userId', 'listId'],
      create: { userId: 'user-1', listId: 'list-1', favoriteOrder: 3 },
      update: { favoriteOrder: 3 },
    }]])
  })

  it('uses order 1 when user has no existing favorites', async () => {
    await toggleFavorite('user-1', 'list-1', true)

    expect(prisma8.calls('UserListFavorite.upsert')[0].args[0]).toMatchObject({ create: { favoriteOrder: 1 } })
  })

  it('deletes the UserListFavorite when unfavoriting', async () => {
    await toggleFavorite('user-1', 'list-1', false)

    expect(prisma8.calls('UserListFavorite.deleteAndCount').map(call => call.where))
      .toEqual([[{ userId: 'user-1', listId: 'list-1' }]])
    expect(prisma8.calls('UserListFavorite.upsert')).toEqual([])
  })
})

describe('hydrateListFavorites', () => {
  it('sets isFavorite and favoriteOrder on each list', async () => {
    prisma8.answer('UserListFavorite.all', [
      { listId: 'list-1', favoriteOrder: 1 },
      { listId: 'list-3', favoriteOrder: 2 },
    ])

    const lists = [
      { id: 'list-1', isFavorite: false, favoriteOrder: null },
      { id: 'list-2', isFavorite: false, favoriteOrder: null },
      { id: 'list-3', isFavorite: false, favoriteOrder: null },
    ]

    const result = await hydrateListFavorites(lists, 'user-1')

    expect(result[0].isFavorite).toBe(true)
    expect(result[0].favoriteOrder).toBe(1)
    expect(result[1].isFavorite).toBe(false)
    expect(result[1].favoriteOrder).toBeNull()
    expect(result[2].isFavorite).toBe(true)
    expect(result[2].favoriteOrder).toBe(2)
  })

  it('returns empty array for empty input', async () => {
    const result = await hydrateListFavorites([], 'user-1')
    expect(result).toEqual([])
    expect(prisma8.calls('UserListFavorite.all')).toEqual([])
  })
})

describe('hydrateSingleListFavorite', () => {
  it('sets isFavorite=true when favorite exists', async () => {
    prisma8.answer('UserListFavorite.first', { favoriteOrder: 5 })

    const list = { id: 'list-1', isFavorite: false, favoriteOrder: null as number | null }
    const result = await hydrateSingleListFavorite(list, 'user-1')

    expect(result.isFavorite).toBe(true)
    expect(result.favoriteOrder).toBe(5)
  })

  it('sets isFavorite=false when no favorite exists', async () => {
    const list = { id: 'list-1', isFavorite: true, favoriteOrder: 3 as number | null }
    const result = await hydrateSingleListFavorite(list, 'user-1')

    expect(result.isFavorite).toBe(false)
    expect(result.favoriteOrder).toBeNull()
  })
})
