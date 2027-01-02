/**
 * What the My Tasks preferences accept, and what they start as.
 *
 * Shared by the routes that store them, the web hook that edits them and the
 * settings popover that offers them, so the three cannot drift: the popover
 * used to offer three values the API rejected (AWTD-1324). Matches what iOS
 * offers and defaults to (MyTasksFilterSheet.swift, MyTasksPreferences.swift).
 */

import { coreDueDateWindow } from '@/lib/date-filter-utils'
import { coreSortBy } from '@/lib/task-sort'
import { viewFilterValues, type ViewFilterValues } from '@/lib/view-filters'

export interface MyTasksPreferences {
  filterPriority?: number[]
  filterAssignee?: string[]
  filterDueDate?: string
  filterCompletion?: string
  sortBy?: string
  manualSortOrder?: string[]
  /**
   * The rest of a list's filters, each holding what the list's field of that name does (ADEV-1556,
   * astrid-core D81). Applied by lib/my-tasks-filters.ts.
   */
  filterAssignedBy?: string
  filterHiddenStatuses?: string
  filterRepeating?: string
  filterInLists?: string
  /**
   * "Assigned to me by others" (ADEV-1741, astrid-core D81 point 10): what My Tasks shows whatever
   * its date filter says. It only adds tasks, so it is not a filter and Clear leaves it alone.
   */
  includeAssigned?: string
}

/** The preferences that are one free value: a person, a list or board states can be named in them. */
export const MY_TASKS_TEXT_FILTERS = ['filterAssignedBy', 'filterHiddenStatuses', 'filterRepeating', 'filterInLists'] as const

export const MY_TASKS_DUE_DATE_VALUES: readonly string[] = ['all', 'overdue', 'today', 'this_week', 'this_month', 'no_date']
export const MY_TASKS_COMPLETION_VALUES: readonly string[] = ['default', 'all', 'completed', 'incomplete']
export const MY_TASKS_INCLUDE_ASSIGNED_VALUES: readonly string[] = ['none', 'recent', 'all']
export const MY_TASKS_SORT_VALUES: readonly string[] = ['auto', 'priority', 'when', 'manual', 'createdAt', 'completedAt']

/**
 * Values the preferences used to offer and no longer do (AWTD-1583, astrid-core D33/D35): every
 * client now reads the windows and orders above, and nothing else. They are still ACCEPTED, so an
 * open tab or an older build saving one is not refused, and they are rewritten to the nearest
 * offered value on the way in and on the way out — see {@link normalizeMyTasksPreferences}.
 */
export const RETIRED_MY_TASKS_DUE_DATE_VALUES: readonly string[] = ['tomorrow', 'this_calendar_week', 'this_calendar_month']
export const RETIRED_MY_TASKS_SORT_VALUES: readonly string[] = ['assignee', 'completed', 'incomplete']

/**
 * The preferences with any retired value rewritten (AWTD-1583): a retired window becomes the
 * nearest window every client reads (`coreDueDateWindow`), a retired order becomes `auto`, which
 * is how every client already sorted it. Other fields are untouched; so is an object with nothing
 * to rewrite (it is returned as is).
 */
export function normalizeMyTasksPreferences<T extends MyTasksPreferences>(preferences: T): T {
  const filterDueDate = coreDueDateWindow(preferences.filterDueDate)
  const sortBy = preferences.sortBy && coreSortBy(preferences.sortBy)
  if (filterDueDate === preferences.filterDueDate && sortBy === preferences.sortBy) return preferences
  return { ...preferences, filterDueDate, sortBy }
}

export const MY_TASKS_DEFAULTS: MyTasksPreferences = {
  filterPriority: [],
  filterAssignee: [],
  filterDueDate: 'all',
  filterCompletion: 'default',
  sortBy: 'auto',
  manualSortOrder: [],
  filterAssignedBy: 'all',
  filterHiddenStatuses: '',
  filterRepeating: 'all',
  filterInLists: 'dont_filter',
  includeAssigned: 'none',
}

/** The preferences as Sort & Filters shows them: a list's values, under a list's names (ADEV-1560). */
export type MyTasksView = ViewFilterValues & { sortBy: string; includeAssigned: string }

export function myTasksView(preferences: MyTasksPreferences): MyTasksView {
  const { filterPriority, sortBy } = preferences
  return {
    ...viewFilterValues({
      ...preferences,
      filterPriority: filterPriority?.length ? String(filterPriority[0]) : null,
      // Not read: My Tasks is what is assigned to you (astrid-core D25).
      filterAssignee: null,
    }),
    sortBy: sortBy || 'auto',
    includeAssigned: preferences.includeAssigned || 'none',
  }
}

/** A change made in Sort & Filters as the preferences save it. */
export function myTasksPatch(patch: Partial<MyTasksView>): Partial<MyTasksPreferences> {
  const { filterPriority, filterAssignee: _notOffered, ...rest } = patch
  if (filterPriority === undefined) return rest
  return { ...rest, filterPriority: filterPriority === 'all' ? [] : [Number(filterPriority)] }
}
