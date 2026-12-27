/**
 * Does a row offer Copy instead of its status control (ADEV-1337)? astrid-core's `copyOnly`: the
 * task is in a public list and this person may not edit it. Owners, admins and members keep the
 * control on their own public list, as on iOS.
 */
import { browserComposerCore, browserCoreRules } from '@/lib/core-rules/browser'
import type { Task, TaskList } from '@/types/task'

/**
 * `openList` is the list on screen. It stands in for the task's own copy of that list, which the
 * task list API sends without `privacy`, so on its own it never reads as public.
 *
 * False when core cannot answer or nobody is signed in: the row keeps its control and the server
 * decides.
 */
export function isCopyOnlyTask(task: Task, userId: string | null | undefined, openList?: TaskList | null): boolean {
  if (!userId) return false
  const lists = (task.lists ?? []).filter(Boolean).map(list => (list.id === openList?.id ? openList : list))
  // A task in no public list is never copy-only, so most rows never ask.
  if (!lists.some(list => list.privacy === 'PUBLIC')) return false
  const door = browserCoreRules()
  const adapter = browserComposerCore()
  if (!door?.answers('copyOnly') || !adapter) return false
  return adapter.askCopyOnlyThroughCore(door.runJson, task, lists, userId) ?? false
}
