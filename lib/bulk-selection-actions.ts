/**
 * What happens when an action reaches the whole selection (ADEV-705). Loaded on demand, the first
 * time someone acts on several tasks at once: the selection itself (gestures, the selected style)
 * is in the first load, this is not.
 *
 * Core's `selectionPlan` says which tasks an action reaches and which it skips (a task the person
 * cannot edit, one that is gone, a move to Waiting with no date or blocker). Each applied task then
 * goes through the same single-task write as before, in selection order, so each follows its own
 * rules. After any action that skipped tasks, one line says how many and why.
 */
import { postponeTaskDueDate, shiftTaskDueDate } from '@/lib/date-comparison'
import { canUserEditTask } from '@/lib/list-permissions'
import { askCore, type SelectionAction, type SelectionPlan, type SelectionTarget } from '@/lib/selection'
import { WAITING_ROLE } from '@/lib/waiting-rules'
import type { Task, TaskList, User } from '@/types/task'

type Translate = (key: string, replacements?: Record<string, string>) => string

/** Which of `targets` the action reaches, and which it skips. */
export function planSelection(action: SelectionAction, targets: readonly SelectionTarget[]): SelectionPlan | null {
  return askCore<SelectionPlan>('selectionPlan', { action, targets })
}

/** The locale files make a plural with a `One` key beside the key (`copied` / `copiedOne`). */
export function countedCopy(t: Translate, key: string, count: number, replacements: Record<string, string> = {}): string {
  return t(count === 1 ? `${key}One` : key, { ...replacements, count: String(count) })
}

/**
 * The one line that says how many were skipped and why, or null when none were. Core hands back
 * the grouped reasons; the wording is ours (`tasks.bulk.skipped.<reason>`, plural by count).
 */
export function skippedNoticeLine(plan: SelectionPlan, t: Translate): string | null {
  if (!plan.notice) return null
  return plan.notice.reasons.map(({ reason, count }) => countedCopy(t, `tasks.bulk.skipped.${reason}`, count)).join('; ')
}
type Toast = (toast: { title?: string; description?: string; duration?: number }) => unknown

interface Say {
  t: Translate
  toast: Toast
}

function sayWhatWasSkipped(plan: SelectionPlan, { t, toast }: Say) {
  const line = skippedNoticeLine(plan, t)
  if (line) toast({ title: line, duration: 3000 })
}

/** Plan `action` over `ids`, run `write` on each task it reaches, then say what was skipped. */
export async function applyToSelection(
  action: SelectionAction,
  ids: readonly string[],
  tasks: readonly Task[],
  canEdit: (task: Task) => boolean,
  write: (task: Task) => void | Promise<void>,
  say: Say,
): Promise<SelectionPlan | null> {
  const byId = new Map(tasks.map(task => [task.id, task]))
  const plan = planSelection(action, ids.map(id => {
    const task = byId.get(id)
    return task ? { id, canEdit: canEdit(task) } : { id, found: false }
  }))
  if (!plan) return null
  for (const id of plan.applied) {
    const task = byId.get(id)
    if (task) await write(task)
  }
  sayWhatWasSkipped(plan, say)
  return plan
}

/** The shortcuts that act on the whole selection, each the same write it makes on one task. */
export type BulkShortcut =
  | { kind: 'setPriority'; priority: 0 | 1 | 2 | 3 }
  | { kind: 'postpone' | 'removeDueDate' | 'dueDateEarlier' | 'dueDateLater' | 'assignToNoOne' | 'complete' }

/** The plan's action, and what each applied task becomes. `complete` reopens them all once every one is done. */
export function shortcutWrite(shortcut: BulkShortcut, ids: readonly string[], tasks: readonly Task[]): { action: SelectionAction; change: (task: Task) => Task } {
  switch (shortcut.kind) {
    case 'setPriority':
      return { action: { kind: 'setPriority' }, change: task => ({ ...task, priority: shortcut.priority }) }
    case 'postpone':
      return { action: { kind: 'setDueDate' }, change: task => ({ ...task, ...postponeTaskDueDate(task.dueDateTime, !!task.isAllDay) }) }
    case 'removeDueDate':
      return { action: { kind: 'setDueDate' }, change: task => ({ ...task, dueDateTime: null, isAllDay: false }) }
    case 'dueDateEarlier':
    case 'dueDateLater': {
      const days = shortcut.kind === 'dueDateEarlier' ? -1 : 1
      return { action: { kind: 'setDueDate' }, change: task => ({ ...task, ...shiftTaskDueDate(task.dueDateTime, !!task.isAllDay, days) }) }
    }
    case 'assignToNoOne':
      return { action: { kind: 'setAssignee' }, change: task => ({ ...task, assigneeId: null }) }
    case 'complete': {
      const everyOneDone = ids.length > 0 && ids.every(id => tasks.find(task => task.id === id)?.completed)
      return { action: { kind: everyOneDone ? 'reopen' : 'complete' }, change: task => ({ ...task, completed: !everyOneDone }) }
    }
  }
}

/** A task with a date still to come has a reason to wait; a blocker is not on the client's task. */
const hasFutureDate = (task: Task) => {
  const due = task.dueDateTime ? new Date(task.dueDateTime).getTime() : NaN
  return Number.isFinite(due) && due > Date.now()
}

/**
 * Dragging one of the selected cards onto a column moves them all. Returns false, having moved
 * nothing, when core cannot answer, so the caller can move the one card as before.
 */
export function moveSelectionToColumn(
  ids: readonly string[],
  column: { id: string },
  tasks: readonly Task[],
  lists: readonly TaskList[],
  currentUser: User | null | undefined,
  move: (task: Task) => void,
  say: Say,
): boolean {
  const byId = new Map(tasks.map(task => [task.id, task]))
  const targets: SelectionTarget[] = ids.map(id => {
    const task = byId.get(id)
    if (!task) return { id, found: false }
    const list = task.lists?.[0] ?? lists[0]
    return { id, canEdit: list && currentUser ? canUserEditTask(currentUser, task, list) : true, hasWaitCondition: hasFutureDate(task) }
  })
  const plan = planSelection({ kind: 'moveToColumn', waiting: column.id === WAITING_ROLE }, targets)
  if (!plan) return false
  for (const id of plan.applied) {
    const task = byId.get(id)
    if (task) move(task)
  }
  sayWhatWasSkipped(plan, say)
  return true
}

/** The lists a task is in after a drop: Shift adds the list, a plain drop makes it the only one. */
export function nextListIds(held: ReadonlySet<string>, listId: string, add: boolean): string[] {
  return add ? Array.from(new Set([...held, listId])) : [listId]
}

/**
 * Dragging one of the selected tasks onto a list in the sidebar carries the rest. Returns false,
 * having changed nothing, when core cannot answer, so the caller can drop the one task as before.
 */
export async function dropSelectionOnList(
  ids: readonly string[],
  target: { list: TaskList; add: boolean; currentListId: string },
  tasks: readonly Task[],
  lists: readonly TaskList[],
  canEdit: (task: Task) => boolean,
  updateTaskLists: (taskId: string, listIds: string[], currentTask?: Task) => Promise<Task | null>,
  setTasks: React.Dispatch<React.SetStateAction<Task[]>>,
  say: Say,
): Promise<boolean> {
  const plan = await applyToSelection({ kind: 'addToList' }, ids, tasks, canEdit, () => {}, { t: say.t, toast: () => {} })
  if (!plan) return false

  const byId = new Map(tasks.map(task => [task.id, task]))
  const current = lists.find(list => list.id === target.currentListId)
  let moved = 0
  for (const id of plan.applied) {
    const task = byId.get(id)
    if (!task) continue
    const held = new Set((task.lists ?? []).map(list => list.id))
    if (current && !current.isVirtual) held.add(current.id)
    const next = nextListIds(held, target.list.id, target.add)
    if (next.length === held.size && next.every(candidate => held.has(candidate))) continue
    try {
      if (!(await updateTaskLists(id, next, task))) continue
      const nextLists = lists.filter(list => next.includes(list.id))
      setTasks(prev => prev.map(item => (item.id === id ? { ...item, lists: nextLists } : item)))
      moved += 1
    } catch {
      // The task keeps its lists; the count below does not include it.
    }
  }

  const skipped = skippedNoticeLine(plan, say.t)
  say.toast({
    title: moved > 0
      ? countedCopy(say.t, target.add ? 'tasks.bulk.addedToList' : 'tasks.bulk.movedToList', moved, { list: target.list.name })
      : say.t('tasks.bulk.nothingChanged'),
    ...(skipped ? { description: skipped } : {}),
    duration: 2500,
  })
  return true
}
