/**
 * The filters My Tasks shares with a list and applies nowhere else: Assigned By, Board State,
 * Repeating and List Membership (ADEV-1560). Completion, priority and due date stay where every
 * list applies them (hooks/useFilterState.ts).
 *
 * astrid-core answers it: its My Tasks `rows`, asked with only these four set. Until the browser
 * door has loaded the saved list's matchers stand in, as they do for a project
 * (lib/project-view-filters.ts), so My Tasks never opens unfiltered.
 *
 * "Assigned to me by others" is here too (`keptPastDateFilter`), and only core answers it.
 */
import { matchesInListsFilter } from '@/lib/in-lists-filter'
import { MY_TASKS_TEXT_FILTERS, type MyTasksPreferences, type MyTasksView } from '@/lib/my-tasks-preferences'
import { askViewCore } from '@/lib/project-view'
import { matchesStatusFilter, parseHiddenStatuses, readableHiddenStatuses } from '@/lib/status-filter'
import { VIEW_NO_FILTER } from '@/lib/view-filters'
import { applyVirtualListFilter } from '@/lib/virtual-list-utils'
import type { Task, TaskList } from '@/types/task'

/** The ids core keeps of `tasks` under these My Tasks preferences, or null while it cannot answer. */
function coreKeeps(tasks: object[], myTasks: MyTasksPreferences, currentUserId: string | undefined): ReadonlySet<string> | null {
  const now = new Date()
  const answer = askViewCore({
    kind: 'rows',
    tasks,
    lists: [],
    currentUserId: currentUserId ?? null,
    idsOnly: true,
    now: now.toISOString(),
    utcOffsetMinutes: -now.getTimezoneOffset(),
    myTasks: { ...myTasks, filterCompletion: 'all' },
  }) as { ids?: unknown } | null
  return Array.isArray(answer?.ids) ? new Set(answer.ids as string[]) : null
}

const NOTHING: ReadonlySet<string> = new Set()

/**
 * What "Assigned to me by others" shows whatever the date filter says (ADEV-1741), with what the
 * date filter keeps anyway: core is asked the two together. Nothing when the setting is off, and
 * nothing until core has loaded, so My Tasks then follows its date filter alone.
 */
export function keptPastDateFilter(tasks: Task[], view: MyTasksView, currentUserId: string | undefined): ReadonlySet<string> {
  const { filterDueDate, includeAssigned } = view
  if (includeAssigned === 'none') return NOTHING
  // Only what the two read: this is asked on every filter pass, and a task's text and comments are long.
  const asked = tasks.map(({ id, assigneeId, assignee, creatorId, createdAt, assignedBy, assignedAt, dueDateTime, isAllDay, completed }) => ({
    id, assigneeId: assigneeId ?? assignee?.id, creatorId, createdAt, assignedBy, assignedAt, dueDateTime, isAllDay: isAllDay ?? false, completed,
  }))
  return coreKeeps(asked, { filterDueDate, includeAssigned }, currentUserId) ?? NOTHING
}

/** `tasks` are already the reader's own (lib/my-tasks-scope.ts); this only narrows them. */
export function filterMyTasks(tasks: Task[], view: MyTasksView, currentUserId: string | undefined): Task[] {
  if (MY_TASKS_TEXT_FILTERS.every(field => view[field] === VIEW_NO_FILTER[field])) return tasks

  const asked = Object.fromEntries(MY_TASKS_TEXT_FILTERS.map(field => [field, view[field]]))
  const kept = coreKeeps(
    tasks,
    { ...asked, filterHiddenStatuses: readableHiddenStatuses(view.filterHiddenStatuses) ?? '' },
    currentUserId,
  )
  if (kept) return tasks.filter(task => kept.has(task.id))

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
