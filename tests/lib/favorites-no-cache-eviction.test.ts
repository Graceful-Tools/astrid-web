/**
 * AWTD-1320: toggling a favourite evicted the user's whole cached list set
 * (legacy AND v1, via a pattern delete). Both list GETs hydrate isFavorite /
 * favoriteOrder AFTER the cache read, so the cached rows never carried them —
 * the eviction only bought a cold reload of every list with three relation
 * includes. The favourite must still be written.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const redis = vi.hoisted(() => ({
  RedisCache: { invalidate: { userLists: vi.fn(), userListsAllVersions: vi.fn() }, delPattern: vi.fn(), del: vi.fn() },
}))
vi.mock('@/lib/redis', () => redis)

const { toggleFavorite } = await import('@/lib/favorites')
const { prisma8 } = await import('@/tests/helpers/fake-prisma8')

beforeEach(() => {
  vi.clearAllMocks()
  prisma8.reset()
  prisma8.answer('UserListFavorite.upsert', {})
  prisma8.answer('UserListFavorite.deleteAndCount', 1)
})

describe('toggleFavorite cache (AWTD-1320)', () => {
  it.each([true, false])('favourite=%s writes the row and evicts nothing', async isFavorite => {
    await toggleFavorite('u1', 'l1', isFavorite)

    expect(prisma8.calls(isFavorite ? 'UserListFavorite.upsert' : 'UserListFavorite.deleteAndCount')).toHaveLength(1)
    expect(redis.RedisCache.invalidate.userLists).not.toHaveBeenCalled()
    expect(redis.RedisCache.invalidate.userListsAllVersions).not.toHaveBeenCalled()
    expect(redis.RedisCache.delPattern).not.toHaveBeenCalled()
  })
})
