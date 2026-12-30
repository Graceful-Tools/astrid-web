/**
 * The filters My Tasks shares with a list and applies nowhere else: Assigned By, Board State,
 * Repeating and List Membership (ADEV-1560). Completion, priority and due date stay where every
 * list applies them (hooks/useFilterState.ts).
 *
 * astrid-core answers it: its My Tasks `rows`, asked with only these four set. Until the browser
 * door has loaded the saved list's matchers stand in, as they do for a project
 * (lib/project-view-filters.ts), so My Tasks never opens unfiltered.
 */
import { matchesInListsFilter } from '@/lib/in-lists-filter'
import { MY_TASKS_TEXT_FILTERS, type MyTasksView } from '@/lib/my-tasks-preferences'
import { askViewCore } from '@/lib/project-view'
import { matchesStatusFilter, parseHiddenStatuses, readableHiddenStatuses } from '@/lib/status-filter'
import { VIEW_NO_FILTER } from '@/lib/view-filters'
import { applyVirtualListFilter } from '@/lib/virtual-list-utils'
import type { Task, TaskList } from '@/types/task'

/** `tasks` are already the reader's own (lib/my-tasks-scope.ts); this only narrows them. */
export function filterMyTasks(tasks: Task[], view: MyTasksView, currentUserId: string | undefined): Task[] {
  if (MY_TASKS_TEXT_FILTERS.every(field => view[field] === VIEW_NO_FILTER[field])) return tasks

  const now = new Date()
  const asked = Object.fromEntries(MY_TASKS_TEXT_FILTERS.map(field => [field, view[field]]))
  const answer = askViewCore({
    kind: 'rows',
    tasks,
    lists: [],
    currentUserId: currentUserId ?? null,
    idsOnly: true,
    now: now.toISOString(),
    utcOffsetMinutes: -now.getTimezoneOffset(),
    myTasks: {
      ...asked,
      filterHiddenStatuses: readableHiddenStatuses(view.filterHiddenStatuses) ?? '',
      filterCompletion: 'all',
    },
  }) as { ids?: unknown } | null
  if (Array.isArray(answer?.ids)) {
    const kept = new Set(answer.ids)
    return tasks.filter(task => kept.has(task.id))
  }

  const hidden = parseHiddenStatuses(view.filterHiddenStatuses)
  const asSavedList = {
    id: 'my-tasks-filters',
    isVirtual: true,
    filterAssignedBy: view.filterAssignedBy,
    filterRepeating: view.filterRepeating,
  } as unknown as TaskList
  return applyVirtualListFilter(tasks, asSavedList, currentUserId ?? '')
    .filter(task => matchesInListsFilter(task, view.filterInLists) && matchesStatusFilter(task, hidden))
}
