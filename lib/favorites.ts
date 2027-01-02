/**
 * Per-user list favorites — read/write helpers for UserListFavorite table.
 */

import { getPrisma8 } from '@/lib/prisma8'
import type { Prisma8Transaction } from '@/lib/prisma8-transaction'

/**
 * Toggle a list as favorite for a specific user.
 * When favoriting, assigns the next available order. Pass `tx` to write inside a transaction.
 */
export async function toggleFavorite(
  userId: string,
  listId: string,
  isFavorite: boolean,
  tx?: Prisma8Transaction
): Promise<void> {
  const { UserListFavorite } = (tx ?? await getPrisma8()).orm.public
  if (isFavorite) {
    // Find current max order for this user
    const max = await UserListFavorite
      .where({ userId })
      .orderBy(favorite => favorite.favoriteOrder.desc())
      .select('favoriteOrder')
      .first()
    const nextOrder = (max?.favoriteOrder ?? 0) + 1

    await UserListFavorite.upsert({
      conflictOn: ['userId', 'listId'],
      create: { userId, listId, favoriteOrder: nextOrder },
      update: { favoriteOrder: nextOrder },
    })
  } else {
    await UserListFavorite.where({ userId, listId }).deleteAndCount()
  }

  // No cache eviction: both list GETs hydrate favourites AFTER the cache read,
  // so the cached rows never carry them (AWTD-1320).
}

/**
 * Hydrate isFavorite / favoriteOrder onto list objects for a specific user.
 * Mutates the list objects in place and returns them.
 */
export async function hydrateListFavorites<
  T extends { id: string; isFavorite?: boolean; favoriteOrder?: number | null }
>(lists: T[], userId: string): Promise<T[]> {
  if (lists.length === 0) return lists

  const db = await getPrisma8()
  const favorites = await db.orm.public.UserListFavorite.where({ userId }).select('listId', 'favoriteOrder').all()

  const favMap = new Map(favorites.map((f) => [f.listId, f.favoriteOrder]))

  for (const list of lists) {
    const order = favMap.get(list.id)
    if (order !== undefined) {
      list.isFavorite = true
      list.favoriteOrder = order
    } else {
      list.isFavorite = false
      list.favoriteOrder = null
    }
  }

  return lists
}

/**
 * Hydrate a single list's favorite state for a user.
 */
export async function hydrateSingleListFavorite<
  T extends { id: string; isFavorite?: boolean; favoriteOrder?: number | null }
>(list: T, userId: string): Promise<T> {
  const db = await getPrisma8()
  const fav = await db.orm.public.UserListFavorite.where({ userId, listId: list.id }).select('favoriteOrder').first()

  list.isFavorite = !!fav
  list.favoriteOrder = fav?.favoriteOrder ?? null
  return list
}
