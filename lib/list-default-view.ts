/**
 * A list's default view, the client-safe half (ADEV-694, ADEV-697).
 *
 * The server half (lib/list-view-preferences.ts) imports prisma, so what the browser needs lives
 * here: which fields make up a default, the two request bodies, and whether the caller follows it.
 * Spec: astrid-core docs/LIST_DEFAULT_VIEW.md.
 */

import { coreSortBy } from '@/lib/task-sort'
import { VIEW_NO_FILTER } from '@/lib/view-filters'

/** The sort and filters that have a `TaskList` column, so can be a list's default view. */
export const LIST_DEFAULT_VIEW_FIELDS = [
  'sortBy',
  'filterPriority',
  'filterAssignee',
  'filterDueDate',
  'filterCompletion',
  'filterRepeating',
  'filterAssignedBy',
  'filterInLists',
] as const

export type ListDefaultViewField = (typeof LIST_DEFAULT_VIEW_FIELDS)[number]

/** A list's default view as its payload carries it: every field, `null` for one not set. */
export type ListDefaultViewValues = Record<ListDefaultViewField, string | null>

/** `PUT /api/v1/lists/:id` body that makes the caller's current view the list's default. */
export function setDefaultViewBody(list: Partial<Record<ListDefaultViewField, string | null>>) {
  // Sent whole, a null meaning "none", so a replay later still writes what was chosen.
  const defaultView = Object.fromEntries(
    LIST_DEFAULT_VIEW_FIELDS.map(field => [field, list[field] ?? null]),
  ) as ListDefaultViewValues
  return { defaultView }
}

/**
 * The default view a list's own columns hold, or `null` when it has none (ADEV-1711). Every new
 * list is saved sorted `auto` (ADEV-894), so that alone is nobody's choice; nor is a filter saved
 * as "not filtering".
 *
 * Read it from the list's columns, before a person's own view is laid over them.
 */
export function listDefaultViewOf(
  list: Partial<Record<ListDefaultViewField, string | null>>,
): ListDefaultViewValues | null {
  const { defaultView } = setDefaultViewBody(list)
  const chosen = LIST_DEFAULT_VIEW_FIELDS.some(field => {
    const value = defaultView[field]
    if (!value) return false
    return field === 'sortBy' ? coreSortBy(value) !== 'auto' : value !== VIEW_NO_FILTER[field]
  })
  return chosen ? defaultView : null
}

/** `PUT /api/v1/lists/:id` body that returns the caller to the list's default view. */
export function returnToDefaultViewBody() {
  return { resetView: true }
}

/**
 * Does the caller see the list's default (no view of their own)? `undefined` means the server did
 * not say, which reads as their own view, so a list from an older server behaves as it always did.
 */
export function followsListDefaultView(list: { followsDefaultView?: boolean | null }): boolean {
  return list.followsDefaultView === true
}
