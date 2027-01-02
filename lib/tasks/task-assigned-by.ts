/**
 * Who gave a task its current assignee, and when (ADEV-393).
 *
 * The "Reply, Reassign & Ready" button (lib/reply-hand-back.ts, astrid-ios `ReplyHandBack.swift`)
 * hands a task back to whoever asked. When an agent assigns a task to a person without a word,
 * there is no comment to read the asker from: system lines are authorless, and an agent-filed
 * task's `creatorId` is the human who owns the OAuth client. The `TaskEvent` trail does know —
 * an `assigned` row carries the actor, and an agent writing through the v1 API is recorded as the
 * agent (`resolveAgentAuthor`, actorType `agent`).
 *
 * The value is the newest `assigned` event whose `to` is the task's CURRENT assignee and whose
 * actor is known. Task creation records no event, so a task born assigned has none until someone
 * reassigns it — the fields are then null, and the comments rule alone decides.
 *
 * Best-effort by contract: a failed read yields nulls, never a failed task read.
 */

import { getPrisma8 } from '@/lib/prisma8'
import { createLogger } from '@/lib/logger'

const log = createLogger('tasks.assigned-by')

import type { TaskAssignedBy } from '@/types/task'

/** `TaskAssignedBy` carries no email, ever: it rides every task read a client makes. */
export type { TaskAssignedBy }

export interface TaskAssignment {
  assignedBy: TaskAssignedBy | null
  /** ISO timestamp of the assignment, or null. */
  assignedAt: string | null
}

export const NO_ASSIGNMENT: TaskAssignment = Object.freeze({ assignedBy: null, assignedAt: null }) as TaskAssignment

export interface AssignedEventRow {
  taskId: string
  actorId: string | null
  to: unknown
  createdAt: Date
}

/**
 * The event that gave each task its current assignee: per task, the newest `assigned` row whose
 * `to` equals `assigneeId` and whose actor is known. Pure.
 */
export function pickAssignmentEvents(
  tasks: ReadonlyArray<{ id: string; assigneeId?: string | null }>,
  events: ReadonlyArray<AssignedEventRow>,
): Map<string, { actorId: string; createdAt: Date }> {
  const assigneeOf = new Map(tasks.filter(t => t.assigneeId).map(t => [t.id, t.assigneeId as string]))
  const picked = new Map<string, { actorId: string; createdAt: Date }>()
  for (const event of events) {
    const assigneeId = assigneeOf.get(event.taskId)
    if (!assigneeId || !event.actorId || event.to !== assigneeId) continue
    const current = picked.get(event.taskId)
    if (!current || event.createdAt.getTime() > current.createdAt.getTime()) {
      picked.set(event.taskId, { actorId: event.actorId, createdAt: event.createdAt })
    }
  }
  return picked
}

/**
 * The `assigned` rows a task read includes, so the event path pays no extra statement for them
 * (AWTD-1462's request budget): V1_TASK_READ_INCLUDE spreads this.
 */
export const ASSIGNED_EVENTS_INCLUDE = {
  events: {
    where: { kind: 'assigned', actorId: { not: null } },
    select: { taskId: true, actorId: true, to: true, createdAt: true },
    orderBy: { createdAt: 'desc' as const },
    take: 20,
  },
} as const

type AssignableTask = { id: string; assigneeId?: string | null }

/**
 * Name the actors of already-read events: one primary-key lookup, and none at all when no task
 * was given its current assignee by a known actor.
 */
export async function resolveTaskAssignments(
  tasks: ReadonlyArray<AssignableTask>,
  events: ReadonlyArray<AssignedEventRow>,
): Promise<Map<string, TaskAssignment>> {
  try {
    const picked = pickAssignmentEvents(tasks, events)
    if (picked.size === 0) return new Map()
    const actorIds = [...new Set([...picked.values()].map(event => event.actorId))]
    const db = await getPrisma8()
    const actors = await db.orm.public.User
      .where(user => user.id.in(actorIds))
      .select('id', 'name', 'image', 'isAIAgent')
      .all()
    const actorById = new Map(actors.map(actor => [actor.id, actor]))
    const result = new Map<string, TaskAssignment>()
    for (const [taskId, event] of picked) {
      const actor = actorById.get(event.actorId)
      if (!actor) continue
      result.set(taskId, {
        assignedBy: {
          id: actor.id,
          name: actor.name ?? null,
          image: actor.image ?? null,
          isAIAgent: actor.isAIAgent === true,
        },
        assignedAt: event.createdAt.toISOString(),
      })
    }
    return result
  } catch (err) {
    log.error({ err, count: tasks.length }, 'Failed to name task assigners')
    return new Map()
  }
}

/** `assignedBy` / `assignedAt` for each task, keyed by task id. Tasks with none are absent. */
export async function loadTaskAssignments(
  tasks: ReadonlyArray<AssignableTask>,
): Promise<Map<string, TaskAssignment>> {
  const assigned = tasks.filter(task => task.assigneeId)
  if (assigned.length === 0) return new Map()
  try {
    const db = await getPrisma8()
    const events = await db.orm.public.TaskEvent
      .where({ kind: 'assigned' })
      .where(event => event.taskId.in(assigned.map(task => task.id)))
      .where(event => event.actorId.isNotNull())
      .select('taskId', 'actorId', 'to', 'createdAt')
      .all()
    return await resolveTaskAssignments(assigned, events)
  } catch (err) {
    log.error({ err, count: assigned.length }, 'Failed to read task assignments')
    return new Map()
  }
}
