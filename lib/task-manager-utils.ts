import type { Task, TaskList } from '@/types/task'
import { applyVirtualListFilter } from '@/lib/virtual-list-utils'
import {
  shouldShowCompletedByFilter,
  type CompletionFilterMode,
  type RecentlyCompletedWindow,
} from '@/lib/recently-completed-window'
import { priorityTextClass } from '@/lib/design/priority'
import { isInMyTasksScope } from '@/lib/my-tasks-scope'
import { coreDueDateWindow } from '@/lib/date-filter-utils'

// `parseTaskInput` lives in lib/parse-task-input.ts: it carries the keyword tables for every
// language, which the first load of the task view should not (ADEV-705 gave the bytes back).

/**
 * Get count of incomplete tasks for a specific list
 */
export function getTaskCountForList(tasks: Task[], listId: string): number {
  if (!tasks || !listId) return 0
  return tasks.filter(task =>
    !task.completed && task.lists && task.lists.some(taskList => taskList.id === listId)
  ).length
}

/**
 * Get count of tasks for a virtual/saved filter list
 */
export function getSavedFilterTaskCount(tasks: Task[], list: TaskList, userId?: string): number {
  if (!list || !list.isVirtual || !userId) {
    return 0
  }

  // Apply virtual list filtering to get all matching tasks
  const filteredTasks = applyVirtualListFilter(tasks, list, userId)

  // Count based on the list's completion filter setting
  if (list.filterCompletion === "completed") {
    // For completed-only filters, count completed tasks
    return filteredTasks.filter(task => task.completed).length
  } else if (list.filterCompletion === "all") {
    // For show-all filters, count all tasks
    return filteredTasks.length
  } else {
    // Default and "incomplete" - count only incomplete tasks
    return filteredTasks.filter(task => !task.completed).length
  }
}

/**
 * Check if user can edit list settings
 */
export { canEditListSettings } from "@/lib/list-permissions"


/**
 * Get fixed list task count (for built-in lists like "my-tasks", "today", etc.)
 */
export function getFixedListTaskCount(
  tasks: Task[],
  listType: string,
  userId?: string,
  options?: {
    completionFilter?: CompletionFilterMode
    recentlyCompletedWindow?: RecentlyCompletedWindow | null
  },
): number {
  if (!tasks || !listType || !userId) return 0

  const completionFilter = options?.completionFilter ?? 'default'
  const window = options?.recentlyCompletedWindow ?? null
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())

  switch (listType) {
    case "my-tasks":
      // The ONLY branch that reads `completionFilter`. Callers therefore pass
      // the viewer's filter unconditionally rather than re-deciding here which
      // list it applies to — that rule lives in this switch, not at each call
      // site, so the badge count and the list view cannot disagree.
      return tasks.filter(task =>
        // The same scope the list applies (lib/my-tasks-scope.ts), so the count cannot disagree.
        isInMyTasksScope(task, userId) &&
        shouldShowCompletedByFilter(task, completionFilter, window, now)
      ).length
    case "today":
      return tasks.filter(task => {
        if (!task.dueDateTime || task.completed) return false
        const taskDate = new Date(task.dueDateTime)
        return (
          taskDate.getFullYear() === today.getFullYear() &&
          taskDate.getMonth() === today.getMonth() &&
          taskDate.getDate() === today.getDate()
        )
      }).length
    case "not-in-list":
      return tasks.filter(task =>
        !task.completed && (!task.lists || task.lists.length === 0)
      ).length
    case "assigned":
      return tasks.filter(task =>
        !task.completed && task.creatorId === userId && task.assigneeId !== userId && task.assigneeId !== null
      ).length
    default:
      return 0
  }
}

/**
 * Get My Tasks filter text based on active filters
 * Returns formatted string like "This Week", "!! Only", "Today !!! Only", "○ Only", etc.
 */
export function getMyTasksFilterText(filters: {
  filterDueDate?: string
  filterPriority?: number[]
}): string {
  const { filterPriority = [] } = filters
  // A retired window reads as the one it now filters by (AWTD-1583).
  const filterDueDate = coreDueDateWindow(filters.filterDueDate ?? 'all')

  const hasDateFilter = filterDueDate && filterDueDate !== 'all'
  const hasPriorityFilter = filterPriority && filterPriority.length > 0

  // No filters active
  if (!hasDateFilter && !hasPriorityFilter) {
    return ''
  }

  // Get date filter text
  let dateText = ''
  if (hasDateFilter) {
    switch (filterDueDate) {
      case 'today':
        dateText = 'Today'
        break
      case 'this_week':
        dateText = 'This Week'
        break
      case 'this_month':
        dateText = 'This Month'
        break
      case 'overdue':
        dateText = 'Overdue'
        break
      case 'no_date':
        dateText = 'No Date'
        break
      default:
        dateText = ''
    }
  }

  // Get priority filter text (including ○ for priority 0)
  let priorityText = ''
  if (hasPriorityFilter && filterPriority.length > 0) {
    // Sort priorities in descending order to show highest first
    const sortedPriorities = [...filterPriority].sort((a, b) => b - a)

    // Convert priority numbers to symbols
    const priorityMarks = sortedPriorities.map(p => {
      switch (p) {
        case 3: return '!!!'
        case 2: return '!!'
        case 1: return '!'
        case 0: return '○' // Priority 0 shows as ○
        default: return ''
      }
    }).filter(mark => mark !== '')

    if (priorityMarks.length > 0) {
      priorityText = `${priorityMarks.join(' ')} Only`
    }
  }

  // Combine date and priority filters
  if (dateText && priorityText) {
    return `${dateText} ${priorityText}`
  } else if (dateText) {
    return dateText
  } else if (priorityText) {
    return priorityText
  }

  return ''
}

/**
 * Get Tailwind color class for priority number
 * Maps priority (0-3) to corresponding color
 */
export function getPriorityColorClass(priority: number): string {
  // One colour per priority, from the design tokens. This used to answer
  // orange for 2 where the row drew amber and the pickers yellow.
  return priorityTextClass(priority)
}
