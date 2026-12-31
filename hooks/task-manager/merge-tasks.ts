/**
 * Reconciling a server response into the rendered task list.
 *
 * The two modes are genuinely different and conflating them loses data:
 *
 *   full   the response IS the truth — anything absent no longer exists
 *   delta  the response is a patch — anything absent is simply unchanged
 *
 * Treating a delta like a full response would wipe every task the delta didn't
 * mention, which is why the reconcile stayed a ~1.9 MB full fetch until the API
 * learned to report `deletedIds`.
 */

import type { Task, TaskList } from '@/types/task'

export interface MergeOptions {
  /** True when the request carried `updatedSince`. */
  isDelta: boolean
  /** Ids the server reports as deleted since the cursor. */
  deletedIds: string[]
}

/** Carry over comments loaded on demand in the detail view when the server omits them. */
function withPreservedComments(serverTask: Task, existing: Task | undefined): Task {
  const existingComments = existing?.comments
  if (existingComments && existingComments.length > 0 && !serverTask.comments) {
    return { ...serverTask, comments: existingComments }
  }
  return serverTask
}

export function mergeTasks(prev: Task[], incoming: Task[], options: MergeOptions): Task[] {
  const { isDelta, deletedIds } = options
  const prevById = new Map(prev.map(task => [task.id, task]))
  const deleted = new Set(deletedIds)

  if (!isDelta) {
    // Full response: it is the complete picture. Keep only optimistic rows the
    // server has not seen yet.
    const serverIds = new Set(incoming.map(task => task.id))
    const optimistic = prev.filter(task => !serverIds.has(task.id) && task.id.startsWith('temp-'))
    const merged = incoming.map(task => withPreservedComments(task, prevById.get(task.id)))
    return [...merged, ...optimistic]
  }

  // Delta: start from what is on screen, apply updates, then removals.
  const byId = new Map(prevById)
  for (const task of incoming) {
    byId.set(task.id, withPreservedComments(task, prevById.get(task.id)))
  }
  // Deletion wins over an update in the same batch, so a race cannot resurrect
  // a task the server has already dropped.
  for (const id of deleted) byId.delete(id)

  return Array.from(byId.values())
}

/**
 * Same reconciliation for lists. Lists carry no comments, so this is the task
 * merge without that concern — kept as its own export so call sites read
 * clearly rather than passing a flag.
 */
export function mergeLists<T extends { id: string }>(
  prev: T[],
  incoming: T[],
  options: MergeOptions,
): T[] {
  const { isDelta, deletedIds } = options

  if (!isDelta) {
    const serverIds = new Set(incoming.map(list => list.id))
    const optimistic = prev.filter(list => !serverIds.has(list.id) && list.id.startsWith('temp-'))
    return [...incoming, ...optimistic]
  }

  const byId = new Map(prev.map(list => [list.id, list]))
  for (const list of incoming) byId.set(list.id, list)
  for (const id of deletedIds) byId.delete(id)
  return Array.from(byId.values())
}

/**
 * Put a just-created task on screen exactly once (AWTD-1497).
 *
 * The creator's tab hears its own task_created now, and that SSE echo can
 * arrive before the POST returns. Whichever lands second must replace, not
 * add — the response wins, since it is the fuller row.
 */
export interface OptimisticTaskInput {
  title: string
  description?: string
  listIds?: string[]
  priority?: number
  assigneeId?: string | null
  dueDateTime?: Date | string | null
  isAllDay?: boolean
  repeating?: string
  isPrivate?: boolean
  statusRole?: string | null
  parentTaskId?: string | null
}

/**
 * The card a board shows while the POST is in flight (ADEV-1008). The `temp-`
 * id is what mergeTasks keeps through a full refetch until the server has it.
 */
export function buildOptimisticTask(
  input: OptimisticTaskInput,
  user: { id: string; name?: string | null; email?: string | null; image?: string | null },
  lists: TaskList[],
): Task {
  const now = new Date()
  const creator = { id: user.id, name: user.name ?? null, email: user.email ?? '', image: user.image ?? undefined } as Task['creator']
  return {
    id: `temp-${globalThis.crypto.randomUUID()}`,
    title: input.title,
    description: input.description ?? '',
    priority: (input.priority || 0) as Task['priority'],
    completed: false,
    dueDateTime: input.dueDateTime ? new Date(input.dueDateTime) : null,
    isAllDay: input.isAllDay ?? false,
    assigneeId: input.assigneeId ?? null,
    repeating: (input.repeating as Task['repeating']) || 'never',
    repeatFrom: 'COMPLETION_DATE',
    occurrenceCount: 0,
    isPrivate: input.isPrivate ?? false,
    statusRole: input.statusRole ?? null,
    parentTaskId: input.parentTaskId ?? null,
    lists: (input.listIds ?? [])
      .map(id => lists.find(list => list.id === id))
      .filter((list): list is TaskList => list !== undefined),
    creator,
    creatorId: creator.id,
    createdAt: now,
    updatedAt: now,
    attachments: [],
    comments: [],
  } as Task
}

/** Replace the optimistic row with the server's task, without ever showing both. */
export function settleOptimisticTask(prev: Task[], tempId: string, created: Task): Task[] {
  const without = prev.filter(task => task.id !== tempId && task.id !== created.id)
  const at = prev.findIndex(task => task.id === tempId)
  if (at === -1) return upsertCreatedTask(prev, created)
  // Keep the card where the optimistic row sat.
  const before = prev.slice(0, at).filter(task => task.id !== created.id).length
  return [...without.slice(0, before), created, ...without.slice(before)]
}

export function removeOptimisticTask(prev: Task[], tempId: string): Task[] {
  return prev.filter(task => task.id !== tempId)
}

export function upsertCreatedTask(prev: Task[], task: Task): Task[] {
  return prev.some(existing => existing.id === task.id)
    ? prev.map(existing => (existing.id === task.id ? task : existing))
    : addNewTask(prev, task)
}

/**
 * Add a task the page does not hold. If this tab is still adding it, its optimistic row becomes the
 * task, so the live event that beats the POST never shows it twice (ADEV-1591). Creator and title
 * identify it, as in the server's own duplicate check for a create without a request id. A wrong
 * match corrects itself: the POST's response is added when it lands.
 */
export function addNewTask(prev: Task[], task: Task): Task[] {
  const adding = prev.find(row => row.id.startsWith('temp-') && row.creatorId === task.creatorId && row.title === task.title)
  return adding ? prev.map(row => (row === adding ? task : row)) : [task, ...prev]
}
