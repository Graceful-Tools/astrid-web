/**
 * The tasks a project view's saved filters keep, completion aside (ADEV-1442): what the lanes are
 * drawn from. A board decides completion by its Done column and period, as a list's own board does.
 *
 * astrid-core answers it: its flat `projectView`, asked to show every completion state, names the
 * tasks every other filter keeps. A subtask is asked about as a task of its own, since core's view
 * holds top-level tasks only and the lanes do not. Until the browser door has loaded the saved
 * list's matcher (`applyVirtualListFilter`) stands in, so a filtered board never opens unfiltered.
 */
import type { Task, TaskList } from '@/types/task'
import { askProjectView, projectViewFallback, projectViewIsFiltered, type ProjectViewInput } from '@/lib/project-view'
import { matchesInListsFilter } from '@/lib/in-lists-filter'
import { matchesStatusFilter, parseHiddenStatuses } from '@/lib/status-filter'
import { noSavedFilters } from '@/lib/view-filters'
import { applyVirtualListFilter } from '@/lib/virtual-list-utils'

/**
 * Whether a project that draws no task has some its filters hide: the same view, asked for with no
 * filter, has a task in it (ADEV-1519; `filtersHideTasks` is a list's). It is asked for with the
 * completion filter alone too, which can show tasks done too long ago for the plain view.
 */
export function projectFiltersHideTasks(input: ProjectViewInput, rowIds: readonly string[]): boolean {
  if (!projectViewIsFiltered(input.saved)) return false
  return [null, input.saved.filterCompletion].some(filterCompletion => {
    const saved = { ...input.saved, ...noSavedFilters(), filterCompletion }
    const groups = askProjectView({ ...input, saved })?.groups ?? projectViewFallback(rowIds, input.lists, input.tasks)
    return groups.some(group => group.taskIds.length > 0 || group.columns.some(column => column.taskIds.length > 0))
  })
}

export function filterProjectViewTasks(input: ProjectViewInput): Task[] {
  const saved = { ...input.saved, filterCompletion: null }
  if (!projectViewIsFiltered(saved)) return input.tasks

  const answer = askProjectView({
    ...input,
    tasks: input.tasks.map(task => (task.parentTaskId ? { ...task, parentTaskId: null } : task)),
    saved: { ...saved, viewMode: 'list', sortBy: 'auto', filterCompletion: 'all' },
  })
  if (answer) {
    const kept = new Set(answer.groups.flatMap(group => group.taskIds))
    return input.tasks.filter(task => kept.has(task.id))
  }
  const hidden = parseHiddenStatuses(saved.filterHiddenStatuses)
  const asSavedList = { ...saved, id: 'project-view', isVirtual: true } as unknown as TaskList
  return applyVirtualListFilter(input.tasks, asSavedList, input.currentUserId ?? '')
    .filter(task => matchesInListsFilter(task, saved.filterInLists) && matchesStatusFilter(task, hidden))
}
