import { describe, it, expect, vi, beforeEach } from 'vitest'
import { prisma8, type FakeCall } from '@/tests/helpers/fake-prisma8'

/**
 * Tests that per-user favorites are isolated between users.
 * User A favoriting a list should NOT affect User B's view.
 */

// Per-user state store — shared between mock and tests
const userFavorites = new Map<string, Map<string, number>>()

const asked = (call: FakeCall) => call.where[0] as { userId: string; listId: string }

function answerFromStore() {
  // The person's highest order, which is what toggling asks for.
  prisma8.answer('UserListFavorite.first', (call: FakeCall) => {
    const orders = [...(userFavorites.get(asked(call).userId)?.values() ?? [])]
    return orders.length ? { favoriteOrder: Math.max(...orders) } : null
  })
  prisma8.answer('UserListFavorite.all', (call: FakeCall) =>
    Array.from(userFavorites.get(asked(call).userId) ?? [], ([listId, favoriteOrder]) => ({ listId, favoriteOrder })))
  prisma8.answer('UserListFavorite.upsert', (call: FakeCall) => {
    const { create } = call.args[0] as { create: { userId: string; listId: string; favoriteOrder: number } }
    if (!userFavorites.has(create.userId)) userFavorites.set(create.userId, new Map())
    userFavorites.get(create.userId)!.set(create.listId, create.favoriteOrder)
    return create
  })
  prisma8.answer('UserListFavorite.deleteAndCount', (call: FakeCall) =>
    userFavorites.get(asked(call).userId)?.delete(asked(call).listId) ? 1 : 0)
}

vi.mock('@/lib/redis', () => ({
  RedisCache: {
    invalidate: { userLists: vi.fn().mockResolvedValue(undefined) },
  },
}))

import { toggleFavorite, hydrateListFavorites } from '@/lib/favorites'

beforeEach(() => {
  userFavorites.clear()
  prisma8.reset()
  answerFromStore()
})

describe('Per-user favorite isolation', () => {
  it('User A favoriting a list does not affect User B', async () => {
    await toggleFavorite('user-A', 'list-1', true)

    // User B should not see list-1 as favorited
    const listsForB = [{ id: 'list-1', isFavorite: false, favoriteOrder: null as number | null }]
    await hydrateListFavorites(listsForB, 'user-B')
    expect(listsForB[0].isFavorite).toBe(false)
    expect(listsForB[0].favoriteOrder).toBeNull()

    // User A should see list-1 as favorited
    const listsForA = [{ id: 'list-1', isFavorite: false, favoriteOrder: null as number | null }]
    await hydrateListFavorites(listsForA, 'user-A')
    expect(listsForA[0].isFavorite).toBe(true)
    expect(listsForA[0].favoriteOrder).toBe(1)
  })

  it('each user has independent favorite ordering', async () => {
    await toggleFavorite('user-A', 'list-1', true)
    await toggleFavorite('user-A', 'list-2', true)
    await toggleFavorite('user-B', 'list-2', true)

    const listsForA = [
      { id: 'list-1', isFavorite: false, favoriteOrder: null as number | null },
      { id: 'list-2', isFavorite: false, favoriteOrder: null as number | null },
    ]
    await hydrateListFavorites(listsForA, 'user-A')
    expect(listsForA[0].isFavorite).toBe(true)
    expect(listsForA[0].favoriteOrder).toBe(1)
    expect(listsForA[1].isFavorite).toBe(true)
    expect(listsForA[1].favoriteOrder).toBe(2)

    const listsForB = [
      { id: 'list-1', isFavorite: false, favoriteOrder: null as number | null },
      { id: 'list-2', isFavorite: false, favoriteOrder: null as number | null },
    ]
    await hydrateListFavorites(listsForB, 'user-B')
    expect(listsForB[0].isFavorite).toBe(false)
    expect(listsForB[1].isFavorite).toBe(true)
    expect(listsForB[1].favoriteOrder).toBe(1)
  })

  it('unfavoriting only affects the acting user', async () => {
    await toggleFavorite('user-A', 'list-1', true)
    await toggleFavorite('user-B', 'list-1', true)

    await toggleFavorite('user-A', 'list-1', false)

    const listsForA = [{ id: 'list-1', isFavorite: false, favoriteOrder: null as number | null }]
    await hydrateListFavorites(listsForA, 'user-A')
    expect(listsForA[0].isFavorite).toBe(false)

    const listsForB = [{ id: 'list-1', isFavorite: false, favoriteOrder: null as number | null }]
    await hydrateListFavorites(listsForB, 'user-B')
    expect(listsForB[0].isFavorite).toBe(true)
  })
})
