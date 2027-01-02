/**
 * Toggling a list's favorite state — the rule, with no route around it.
 *
 * Shared by `PATCH /api/lists/:id/favorite` and its v1 twin, which were two
 * independent copies. Same reasoning as lib/reminder-snooze.ts and
 * lib/reminder-dismiss.ts: the routes are not collapsed, because v1's response
 * carries a `meta` envelope and legacy's does not, so each keeps its own auth
 * and formatting and shares the part that was actually duplicated.
 * (Task e0613ae5.)
 */

import { toggleFavorite, hydrateSingleListFavorite } from '@/lib/favorites'
import { hydrateSingleListViewPreferences } from '@/lib/list-view-preferences'
import { getPrisma8 } from '@/lib/prisma8'
import { onList } from '@/lib/prisma8-filters'
import { PERSON_COLUMNS } from '@/lib/user-select'

/** `defaultAssigneeId` may hold this sentinel instead of a user id. */
const UNASSIGNED = 'unassigned'

export type SetListFavoriteResult =
  | { ok: true; list: Record<string, unknown>; isFavorite: boolean }
  | { ok: false; status: 404 | 500; error: string }

export async function setListFavorite(args: {
  userId: string
  listId: string
  isFavorite: boolean
}): Promise<SetListFavoriteResult> {
  const { userId, listId, isFavorite } = args

  // Somebody on the list — a list the caller cannot see must not gain a favorite row.
  const { orm: { public: models } } = await getPrisma8()
  const list = await models.TaskList.where({ id: listId }).where(await onList(userId)).select('id').first()

  if (!list) {
    return { ok: false, status: 404, error: 'List not found or access denied' }
  }

  await toggleFavorite(userId, listId, isFavorite)

  const updatedList = await models.TaskList
    .where({ id: listId })
    .include('owner', user => user.select(...PERSON_COLUMNS))
    .include('listMembers', members => members.include('user', user => user.select(...PERSON_COLUMNS)))
    .first()

  if (!updatedList) {
    return { ok: false, status: 500, error: 'Failed to fetch updated list' }
  }

  // Only resolve a real id — "unassigned" is a sentinel and would never match.
  let defaultAssignee = null
  if (updatedList.defaultAssigneeId && updatedList.defaultAssigneeId !== UNASSIGNED) {
    defaultAssignee = await models.User.where({ id: updatedList.defaultAssigneeId }).select(...PERSON_COLUMNS).first()
  }

  const updatedListWithDefaultAssignee = { ...updatedList, defaultAssignee }
  await hydrateSingleListFavorite(updatedListWithDefaultAssignee, userId)
  await hydrateSingleListViewPreferences(updatedListWithDefaultAssignee, userId)

  return { ok: true, list: updatedListWithDefaultAssignee, isFavorite }
}
