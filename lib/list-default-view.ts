/**
 * A list's default view, the client-safe half (ADEV-694, ADEV-697).
 *
 * The server half (lib/list-view-preferences.ts) imports prisma, so what the browser needs lives
 * here: which fields make up a default, the two request bodies, and whether the caller follows it.
 * Spec: astrid-core docs/LIST_DEFAULT_VIEW.md.
 */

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

/** `PUT /api/v1/lists/:id` body that makes the caller's current view the list's default. */
export function setDefaultViewBody(list: Partial<Record<ListDefaultViewField, string | null>>) {
  // Sent whole, a null meaning "none", so a replay later still writes what was chosen.
  const defaultView: Record<string, string | null> = {}
  for (const field of LIST_DEFAULT_VIEW_FIELDS) defaultView[field] = list[field] ?? null
  return { defaultView }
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
