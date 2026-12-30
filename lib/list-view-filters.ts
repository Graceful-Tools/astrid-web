/**
 * The filters a list saves that have no live form on web: Assigned By, Repeating and List
 * Membership (ADEV-1565). The list view and the list's board both narrow by them here.
 *
 * astrid-core answers it: its `rows`, asked with these three alone, names the tasks they keep.
 * Which tasks the list holds is the caller's, and so are completion and the live filters. Until the
 * browser door has loaded web's own matchers stand in, so a filtered list never opens unfiltered.
 */
import type { Task, TaskList } from '@/types/task'
import { matchesInListsFilter } from '@/lib/in-lists-filter'
import { askViewCore } from '@/lib/project-view'
import { VIEW_NO_FILTER } from '@/lib/view-filters'
import { applyVirtualListFilter } from '@/lib/virtual-list-utils'

export interface SavedListViewFilters {
  /** `current_user`, `not_current_user` or a person's id. */
  assignedBy?: string | null
  /** `not_repeating` or a cadence. */
  repeating?: string | null
  /** `in_list`, `not_in_list` or `list:<id>` (ADEV-701). */
  inLists?: string | null
}

const NARROWS = {
  assignedBy: VIEW_NO_FILTER.filterAssignedBy,
  repeating: VIEW_NO_FILTER.filterRepeating,
  inLists: VIEW_NO_FILTER.filterInLists,
} as const

/** Whether any of the three is set to something other than "not filtering". */
export function savedListViewFiltersNarrow(filters: SavedListViewFilters): boolean {
  return (Object.keys(NARROWS) as Array<keyof typeof NARROWS>)
    .some(key => Boolean(filters[key]) && filters[key] !== NARROWS[key])
}

/** The tasks the three keep, in the order given. */
export function applySavedListViewFilters(tasks: Task[], filters: SavedListViewFilters, currentUserId?: string | null): Task[] {
  if (tasks.length === 0 || !savedListViewFiltersNarrow(filters)) return tasks
  const now = new Date()
  // A view of its own rather than the list, so nothing else the list saves is applied.
  const view = {
    id: 'list-view',
    name: '',
    isVirtual: true,
    filterCompletion: 'all',
    filterAssignedBy: filters.assignedBy ?? null,
    filterRepeating: filters.repeating ?? null,
    filterInLists: filters.inLists ?? null,
  }
  const answer = askViewCore({
    kind: 'rows',
    // Rows are top-level tasks; each task is asked about on its own.
    tasks: tasks.map(task => (task.parentTaskId ? { ...task, parentTaskId: null } : task)),
    list: view,
    lists: [],
    currentUserId: currentUserId ?? null,
    idsOnly: true,
    now: now.toISOString(),
    utcOffsetMinutes: -now.getTimezoneOffset(),
  }) as { ids?: unknown } | null
  if (Array.isArray(answer?.ids)) {
    const kept = new Set(answer.ids)
    return tasks.filter(task => kept.has(task.id))
  }
  // `list:<id>` is matchesInListsFilter's alone.
  return applyVirtualListFilter(tasks, { ...view, filterInLists: null } as unknown as TaskList, currentUserId ?? '')
    .filter(task => matchesInListsFilter(task, filters.inLists))
}
