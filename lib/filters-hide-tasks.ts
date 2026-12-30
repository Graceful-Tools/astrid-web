import { shouldShowCompletedByFilter, type CompletionFilterMode, type RecentlyCompletedWindow } from "@/lib/recently-completed-window"
import { scopeTasksToList } from "@/lib/task-list-scope"
import type { Task, TaskList } from "@/types/task"

interface HiddenTasksInput {
  tasks: Task[]
  selectedListId: string
  /** The selected list, when it is one of the viewer's own. */
  list: TaskList | undefined
  userId: string
  /** The completion filter in use. */
  completion: CompletionFilterMode
}

/**
 * Whether a list that draws no task has some its filters hide: what core's `emptyState` calls
 * `filtered` (ADEV-1519). A filter on a list with no tasks hides nothing, and neither does the one a
 * saved view is made of. A task done too long ago to show is not hidden by a filter either, unless
 * the completion filter in use would show it.
 */
export function filtersHideTasks({ tasks, selectedListId, list, userId, completion }: HiddenTasksInput): boolean {
  const window = (list?.recentlyCompletedWindow ?? null) as RecentlyCompletedWindow | null
  const now = new Date()
  // A subtask is drawn beneath its parent, never as a row of its own.
  return scopeTasksToList(tasks.filter(task => !task.parentTaskId), selectedListId, list, userId)
    .some(task => shouldShowCompletedByFilter(task, "default", window, now) || shouldShowCompletedByFilter(task, completion, window, now))
}
