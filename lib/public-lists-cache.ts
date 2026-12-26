import { RedisCache } from '@/lib/redis'
import { createLogger } from '@/lib/logger'

const log = createLogger('lists.public-cache')

type Privacy = string | null | undefined

/**
 * Drop every cached public-lists page (`GET /api/lists/public`) when a list write
 * touches a public list: it was PUBLIC before the write, is PUBLIC after it, or both.
 * Without this, a list made private or deleted stays visible to everyone else until
 * the page's TTL runs out (ADEV-1258).
 *
 * Pass `before` as null for a create and `after` as null for a delete. Best effort:
 * a cache outage must never fail the write.
 */
export async function invalidatePublicListsCache(before: Privacy, after: Privacy): Promise<void> {
  if (before !== 'PUBLIC' && after !== 'PUBLIC') return
  try {
    await RedisCache.delPattern('public_lists:*')
  } catch (error) {
    log.error({ err: error }, 'Failed to invalidate public lists cache')
  }
}
