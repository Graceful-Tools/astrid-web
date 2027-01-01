/**
 * Per-user list VIEW state — the sort you chose and the filters you applied.
 *
 * Sort and filters were columns on the shared `TaskList` row, so changing a
 * filter on a shared list changed it for every member, on all three platforms.
 * The web UI presents them in a "Sort & Filters" tab next to "Membership" and
 * "Admin Settings" — the two that obviously affect everyone — so the natural
 * reading was that this one is your own view. It wasn't. Two people on one
 * shared list quietly fought over a filter and neither could tell why.
 * (Task aa4e7eb0. Jon, 2026-09-13: "THERE SHOULD BE NO SHARED SAVED FILTERS.")
 *
 * **Keyed on `userId`, which is what "AI agents and humans" means here.** An
 * agent is a `User` row, so an agent's saved filter is its own exactly like a
 * person's — there is one mechanism, not a special case per kind of principal.
 *
 * ## The shape of the fix
 *
 * Structured on `lib/favorites.ts`, which is the established precedent for
 * per-user state about a shared list: the shared row is cached, and the
 * per-user part is overlaid *after* the cache read, so one user's view can
 * never be served to another. The field set has its own precedent too —
 * `User.myTasksPreferences` already stores these same fields per-user for the
 * My Tasks view.
 *
 * **The wire contract does not change.** Reads overlay the caller's values onto
 * the list payload; writes route these fields to the caller's own row instead
 * of the shared column. So every client keeps sending and reading the same
 * fields and silently becomes per-user, with no client change and no breaking
 * migration. `lib/virtual-list-utils.ts` needs no change either: it derives a
 * saved filter's contents from `list.filter*` on the payload, which is now the
 * caller's own — that is what makes saved filters per-user.
 *
 * The `TaskList` columns are KEPT as the fallback. They are the list's default
 * view for someone who has never set one, which is why this is additive rather
 * than a migration that has to move data and can strand people on rollback.
 *
 * ## The list's default view (ADEV-694, ADEV-697)
 *
 * The rule above stands: changing a sort or filter writes only YOUR row. What was
 * missing was a way for one person to choose, once and on purpose, what everyone
 * with no row of their own sees. An owner or admin copies their current view to the
 * `TaskList` columns ({@link LIST_DEFAULT_VIEW_FIELDS}) with `defaultView`, and
 * anyone returns to it with `resetView` (their row is deleted). A person with no row
 * follows the default and sees it change; `followsDefaultView` on the list payload
 * says which state a caller is in, and `listDefaultView` what the default is, or `null`
 * when the list has none (ADEV-1711). Spec: astrid-core docs/LIST_DEFAULT_VIEW.md.
 *
 * `manualSortOrder` is deliberately NOT one of these fields. The hand-arranged
 * order is shared — people arrange a shared list together, and
 * lib/list-manual-order.ts broadcasts it to every member — but the decision to
 * sort BY that order is personal. So `sortBy` moved here and the order did not.
 * (Jon, 2026-09-13.)
 */

import { prisma } from '@/lib/prisma'
import {
  LIST_DEFAULT_VIEW_FIELDS,
  listDefaultViewOf,
  type ListDefaultViewField,
  type ListDefaultViewValues,
} from '@/lib/list-default-view'
import { VIEW_FILTER_KEYS } from '@/lib/view-filters'


/**
 * The fields that belong to a viewer rather than to the list.
 *
 * `isVirtual` / `virtualListType` are deliberately absent: they say what kind
 * of thing the list is, not how you are looking at it. `showSubtasks` is absent
 * too — it is a display setting rather than a sort or a filter, so it stays
 * shared until someone decides otherwise.
 */
export const LIST_VIEW_PREFERENCE_FIELDS = [
  'sortBy',
  // Every filter a list and a project share. `filterHiddenStatuses` (ADEV-397) is per-user only:
  // unlike the others it has no TaskList column, so a user with no row reads null.
  ...VIEW_FILTER_KEYS,
  // "<fieldId>:<valueId>" on a GitHub board (AWTD-1259). Per-user only too, and a list's only.
  'filterProjectField',
] as const

/** What any member may send in a list update. Every other key is a setting, for owner and admins. */
const MEMBER_LIST_UPDATE_FIELDS: readonly string[] = [
  ...LIST_VIEW_PREFERENCE_FIELDS,
  'manualSortOrder',
  'isFavorite',
  // The list's default view (ADEV-697): `resetView` is any member's own view; `defaultView` is
  // owner/admin only, refused with a 403 by the v1 route rather than hidden behind its 404.
  'defaultView',
  'resetView',
]

/** Does this update hold only what any member may change? */
export function isMemberListUpdate(body: Record<string, unknown>): boolean {
  return Object.keys(body).every(key => MEMBER_LIST_UPDATE_FIELDS.includes(key))
}

export type ListViewPreferenceField = (typeof LIST_VIEW_PREFERENCE_FIELDS)[number]

export type ListViewPreferences = Partial<Record<ListViewPreferenceField, string | null>>

export type ListDefaultView = Partial<Record<ListDefaultViewField, string | null>>

/** A list payload carrying the view fields, however it was loaded. */
type ViewPreferenceCarrier = {
  id: string
  followsDefaultView?: boolean
  listDefaultView?: ListDefaultViewValues | null
} & ListViewPreferences

function isViewPreferenceField(key: string): key is ListViewPreferenceField {
  return (LIST_VIEW_PREFERENCE_FIELDS as readonly string[]).includes(key)
}

/**
 * Split a list-update body into the part that belongs to the caller and the
 * part that belongs to the list.
 *
 * Only keys actually PRESENT are returned. Clients round-trip whole list
 * objects, so treating an absent key as "clear it" would have one client's save
 * wipe a filter it never knew about.
 */
export function splitListViewPreferences<T extends Record<string, unknown>>(
  body: T
): { viewPreferences: ListViewPreferences; rest: Record<string, unknown> } {
  const viewPreferences: ListViewPreferences = {}
  const rest: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(body)) {
    if (isViewPreferenceField(key)) {
      // Normalized to string | null: these are all nullable text columns, and a
      // client sending a number for filterPriority should not widen the type.
      viewPreferences[key] = value === null || value === undefined ? null : String(value)
    } else {
      rest[key] = value
    }
  }

  return { viewPreferences, rest }
}

/**
 * The `defaultView` a client sent, reduced to the fields a list can hold, or `null` when it is
 * not an object. A key that is absent is left as the list has it; `null` clears it.
 */
export function parseListDefaultView(value: unknown): ListDefaultView | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const view: ListDefaultView = {}
  for (const field of LIST_DEFAULT_VIEW_FIELDS) {
    const entry = (value as Record<string, unknown>)[field]
    if (entry === undefined) continue
    view[field] = entry === null ? null : String(entry)
  }
  return view
}

/**
 * Return the caller to the list's default view: delete their row, so they follow whatever the
 * list holds. Their own view is the only thing this touches (ADEV-697).
 */
export async function resetListViewPreferences(args: { userId: string; listId: string }): Promise<void> {
  await prisma.userListViewPreference?.deleteMany({
    where: { userId: args.userId, listId: args.listId },
  })
}

/**
 * Save the caller's own view state for one list.
 *
 * Upsert on (userId, listId), writing only the fields provided. Invalidates
 * ONLY this user's cached lists — narrower than the shared columns allowed,
 * where changing a filter had to invalidate every member.
 */
export async function saveListViewPreferences(args: {
  userId: string
  listId: string
  preferences: ListViewPreferences
}): Promise<void> {
  const { userId, listId, preferences } = args
  if (Object.keys(preferences).length === 0) return

  await prisma.userListViewPreference?.upsert({
    where: { userId_listId: { userId, listId } },
    create: { userId, listId, ...preferences },
    update: preferences,
  })

  // No cache eviction: both list GETs overlay preferences AFTER the cache
  // read, so the cached rows never carry them (AWTD-1320).
}

/**
 * Overlay one stored row onto a list payload, leaving absent fields alone.
 * Exported for callers that have already batch-loaded the rows for many users
 * of one list (lib/lists/v1-list-shape.ts, AWTD-1046).
 *
 * Once per row: the list's default is read from its columns here, before the overlay hides them.
 */
export function overlayListViewPreferences(
  list: ViewPreferenceCarrier,
  stored: ListViewPreferences | undefined
): void {
  list.listDefaultView = listDefaultViewOf(list)
  // No row is how a person follows the list's default (ADEV-697); a row is their own view.
  list.followsDefaultView = !stored
  if (!stored) return
  for (const field of LIST_VIEW_PREFERENCE_FIELDS) {
    // `null` in the row is a real value — the user cleared that filter — and
    // must override the list's column. Only `undefined` means "not set", which
    // cannot happen for a column that exists but does for a partial select.
    const value = stored[field]
    if (value !== undefined) {
      list[field] = value
    }
  }
}

/**
 * Overlay the caller's view state onto many lists, in place.
 *
 * Call this AFTER any cache read, exactly as `hydrateListFavorites` is called:
 * the cached payload holds the shared row, and the per-user part is layered on
 * per request. Caching the merged object under a shared key would serve one
 * user's filters to another.
 */
export async function hydrateListViewPreferences<T extends ViewPreferenceCarrier>(
  lists: T[],
  userId: string
): Promise<T[]> {
  if (lists.length === 0) return lists

  // `?.` and the `?? []` fallback mirror lib/favorites.ts, and for the same
  // reason: this sits on the hot list-read path that many tests drive with a
  // partial `prisma` mock. Falling back to the list's own columns is also the
  // right runtime answer — it is exactly the pre-existing behaviour.
  const stored = (await prisma.userListViewPreference?.findMany({
    where: { userId, listId: { in: lists.map(list => list.id) } },
  })) ?? []

  const byListId = new Map(stored.map(row => [row.listId, row as ListViewPreferences]))
  for (const list of lists) {
    overlayListViewPreferences(list, byListId.get(list.id))
  }

  return lists
}

/** Single-list form of {@link hydrateListViewPreferences}. */
export async function hydrateSingleListViewPreferences<T extends ViewPreferenceCarrier>(
  list: T,
  userId: string
): Promise<T> {
  const stored = (await prisma.userListViewPreference?.findUnique({
    where: { userId_listId: { userId, listId: list.id } },
  })) ?? null

  overlayListViewPreferences(list, (stored ?? undefined) as ListViewPreferences | undefined)
  return list
}
