/**
 * The filters of Sort & Filters, once, for a list and for a project (ADEV-1443).
 *
 * The rows, Clear all, the funnel's dot and both saved views (a person's view of a list and of a
 * project) all read this, so a filter added here is on both. It also needs a column of the same name
 * on `UserListViewPreference` and `ProjectBoardView`, and a row in `SortAndFilterRows`;
 * tests/rules/view-filters-parity-adev-1443.test.ts fails until it has the columns.
 *
 * A list's GitHub field filter (`filterProjectField`) is not here: astrid-core does not know it, so
 * a project would be narrowed on the web and not in the apps.
 *
 * Client-safe: no prisma.
 */

/** Each filter's value for "not filtering": what an unset one shows as (core `rows::filter_picks`). */
export const VIEW_NO_FILTER = {
  filterCompletion: 'default',
  filterPriority: 'all',
  filterDueDate: 'all',
  filterAssignee: 'all',
  filterAssignedBy: 'all',
  /** Comma-separated board columns that are hidden (lib/status-filter.ts); none is "show all". */
  filterHiddenStatuses: '',
  filterRepeating: 'all',
  filterInLists: 'dont_filter',
} as const

export type ViewFilterKey = keyof typeof VIEW_NO_FILTER

export const VIEW_FILTER_KEYS = Object.keys(VIEW_NO_FILTER) as ViewFilterKey[]

/** Every filter's value as the rows show it. */
export type ViewFilterValues = Record<ViewFilterKey, string>

/** A saved view's filters, each unset one as "not filtering". */
export function viewFilterValues(saved: { [K in ViewFilterKey]?: string | null }): ViewFilterValues {
  return Object.fromEntries(
    VIEW_FILTER_KEYS.map(key => [key, saved[key] || VIEW_NO_FILTER[key]]),
  ) as ViewFilterValues
}

/** A view with no filter saved. */
export function noSavedFilters(): Record<ViewFilterKey, null> {
  return Object.fromEntries(VIEW_FILTER_KEYS.map(key => [key, null])) as Record<ViewFilterKey, null>
}
