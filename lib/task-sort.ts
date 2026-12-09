import type { Task } from "@/types/task"

/**
 * The orders every client reads (astrid-core `filters::sort_by_setting`, iOS's
 * `sortTasksByListSetting`). Web also sorted by `assignee`, `completed` and `incomplete`; no other
 * client had them, and since AWTD-1583 (astrid-core D33) a saved one reads as auto, as an unknown
 * order always has. `createdAt` is newest first.
 *
 * `policy` (ADEV-281, astrid-core D75) orders by the sort key the server stored on each task's latest
 * estimate under the trade-off policy. It compares; it never evaluates. It is offered only where a
 * policy is stated (components/list-settings/filter-options.tsx), and a client pinned before it reads
 * a saved `policy` as auto.
 *
 * `list` (ADEV-735, core `project_view`) groups a project view by list. It is not an order of
 * tasks: the grouping is the view's, and tasks inside a group, or in a flat view, read as auto, as
 * core's `sort_by_setting` does for any name it has no arm for.
 */
export type TaskSortBy = "auto" | "priority" | "when" | "completedAt" | "manual" | "createdAt" | "policy" | "list"

const RETIRED_SORTS = new Set(["assignee", "completed", "incomplete"])

/** A saved order as one every client reads: a retired web-only order is `auto` (AWTD-1583). */
export function coreSortBy(value: string): string {
  return RETIRED_SORTS.has(value) ? "auto" : value
}

const createdAtOf = (task: Partial<Pick<Task, 'createdAt'>>) => (task.createdAt ? new Date(task.createdAt).getTime() : -Infinity)

/** Newest first; a task with no creation time last (the core reads it as the earliest instant). */
export const newestFirst = (a: Partial<Pick<Task, 'createdAt'>>, b: Partial<Pick<Task, 'createdAt'>>) => {
  const [aCreated, bCreated] = [createdAtOf(a), createdAtOf(b)]
  return aCreated === bCreated ? 0 : bCreated > aCreated ? 1 : -1
}

/** Two stored sort keys, lexicographically, smaller first; a key that is a prefix of the other comes first. */
export function compareSortKeys(a: readonly number[], b: readonly number[]): number {
  const shared = Math.min(a.length, b.length)
  for (let i = 0; i < shared; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  }
  return a.length - b.length
}

/** Earlier due dates first; undated after every dated task. */
function dueDateOrder(a: Task, b: Task): number {
  const aDue = a.dueDateTime ? new Date(a.dueDateTime).getTime() : null
  const bDue = b.dueDateTime ? new Date(b.dueDateTime).getTime() : null
  if (aDue !== null && bDue !== null) return aDue - bDue
  if (aDue !== null) return -1
  if (bDue !== null) return 1
  return 0
}

export function compareTasksBySort(
  a: Task,
  b: Task,
  sortBy: TaskSortBy | string | null | undefined,
  manualOrderMap?: Map<string, number> | null,
): number {
  switch (sortBy) {
    case "priority":
      // iOS's order and the core's (D33, AWTD-1583): completed last, then priority, then due
      // date. It sorted by priority alone, so a finished task could sit between open ones.
      if (a.completed !== b.completed) return a.completed ? 1 : -1
      if ((a.priority || 0) !== (b.priority || 0)) return (b.priority || 0) - (a.priority || 0)
      return dueDateOrder(a, b)

    case "when": {
      // iOS's order and the core's (D33, AWTD-1325): completed last, then due
      // date with undated after, ties by priority. It read `when || dueDate`
      // until AWTD-1325 — `when` was dropped and `dueDate` is legacy, so real
      // tasks compared equal and the sort did nothing.
      if (a.completed !== b.completed) return a.completed ? 1 : -1
      return dueDateOrder(a, b) || (b.priority || 0) - (a.priority || 0)
    }

    case "createdAt":
      return newestFirst(a, b)

    case "policy": {
      // The core's `policy` arm (D75): a finished task sinks, then the stored keys are compared, a
      // task with no key goes after every task with one, and ties fall back to the auto order.
      if (a.completed !== b.completed) return a.completed ? 1 : -1
      const aKey = a.estimate?.sortKey
      const bKey = b.estimate?.sortKey
      if (aKey && bKey) return compareSortKeys(aKey, bKey) || compareTasksBySort(a, b, "auto")
      if (aKey) return -1
      if (bKey) return 1
      return compareTasksBySort(a, b, "auto")
    }

    case "completedAt": {
      // Most recently completed first. Completed tasks lead — the sort exists
      // to review what got done — and the open half keeps the default auto
      // ordering so it stays a usable to-do list rather than scrambling.
      if (a.completed !== b.completed) return a.completed ? -1 : 1
      if (a.completed && b.completed) {
        // completedAt is the real stamp (backdatable by sync); updatedAt is
        // the legacy fallback — same convention as the recently-completed
        // window (lib/recently-completed-window.ts).
        const aStamp = new Date(a.completedAt ?? a.updatedAt ?? 0).getTime()
        const bStamp = new Date(b.completedAt ?? b.updatedAt ?? 0).getTime()
        return bStamp - aStamp
      }
      return compareTasksBySort(a, b, "auto")
    }

    case "manual": {
      // Nothing arranged yet: newest first, the same as createdAt (D33, AWTD-1583).
      if (!manualOrderMap) return newestFirst(a, b)
      return (
        (manualOrderMap.get(a.id) ?? manualOrderMap.size) -
        (manualOrderMap.get(b.id) ?? manualOrderMap.size)
      )
    }

    case "auto":
    default: {
      if (a.completed !== b.completed) return a.completed ? 1 : -1
      if ((a.priority || 0) !== (b.priority || 0)) {
        return (b.priority || 0) - (a.priority || 0)
      }
      const aDue = a.dueDateTime || a.when
      const bDue = b.dueDateTime || b.when
      if (aDue && bDue) return new Date(aDue).getTime() - new Date(bDue).getTime()
      if (aDue && !bDue) return -1
      if (!aDue && bDue) return 1
      if (a.createdAt && b.createdAt) {
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
      }
      return a.title.localeCompare(b.title)
    }
  }
}

export function buildManualOrderMap(
  tasks: Task[],
  manualOrder: string[] | undefined,
): Map<string, number> | null {
  if (!manualOrder || manualOrder.length === 0) return null
  const map = new Map<string, number>(manualOrder.map((id, index) => [id, index]))
  const knownIds = new Set(manualOrder)
  // Tasks the arrangement does not name go after it, newest first — as on iOS and in the core
  // (D33, AWTD-1583). They went oldest first, so a task created since the arrangement sank to
  // the bottom on web and rose to the top of that group everywhere else. Decided by which tasks
  // are unnamed, not by comparing sizes: the saved order may name tasks that are filtered out.
  const fallback = tasks
    .filter(task => !knownIds.has(task.id))
    .sort(newestFirst)
  let nextIndex = manualOrder.length
  fallback.forEach(task => {
    if (!map.has(task.id)) map.set(task.id, nextIndex++)
  })
  return map
}

/**
 * A view's whole manual order: the saved arrangement, keeping only the ids of tasks the view holds
 * (and only strings), then every task it does not name, newest first — the same place
 * `sortTasksForList` gives them (AWTD-1583, astrid-core D33).
 */
export function completeManualOrder(saved: readonly unknown[], tasks: Pick<Task, 'id' | 'createdAt'>[]): string[] {
  const held = new Set(tasks.map(task => task.id))
  const arranged = saved.filter((id): id is string => typeof id === 'string' && held.has(id))
  const named = new Set(arranged)
  const rest = tasks.filter(task => !named.has(task.id)).sort(newestFirst).map(task => task.id)
  return [...arranged, ...rest]
}

export function sortTasksForList(
  tasks: Task[],
  sortBy: TaskSortBy | string | null | undefined,
  manualOrder?: string[] | undefined,
): Task[] {
  const manualOrderMap = sortBy === "manual" ? buildManualOrderMap(tasks, manualOrder) : null
  return [...tasks].sort((a, b) => compareTasksBySort(a, b, sortBy, manualOrderMap))
}
