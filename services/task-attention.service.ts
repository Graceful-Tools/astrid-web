/**
 * Stuck task escalation: the I/O (docs/specs/STUCK_TASK_ESCALATION.md; rules in lib/task-attention.ts).
 *
 * Who a stuck task goes to, the trail an escalation leaves, and the escalation of a task whose
 * agents hit the wake cap. The expired-lease escalation writes its own row inside the lease
 * sweep's transaction (services/agent-claim-lease.service.ts) and calls back here for the rest.
 */
import { prisma } from '@/lib/prisma'
import { CLAIM_ORIGIN_CLEARED } from '@/lib/tasks/v1-task-working'
import { createLogger } from '@/lib/logger'
import { persistNotifications } from '@/lib/notification-store'
import { recordTaskEvents, type TaskEventInput } from '@/lib/task-events'
import { defaultOrchestrationPolicy, escalateTo, parsePolicyOverride, type OrchestrationPolicy } from '@/lib/orchestration-policy'
import { effectiveOrchestrationPolicy } from '@/lib/core-rules/orchestration-core'
import { attentionClearFor, attentionSetFor, escalationComment, type TaskAttentionReason } from '@/lib/task-attention'
import { actorNameOn } from '@/lib/notification-actor'
import { notificationCopy } from '@/lib/notification-copy'
import { wantsPush } from '@/lib/notification-recipient'
import { brandIconUrl } from '@/lib/brand/icons'
import { hasCurrentHandoffMarker } from '@/lib/agent-task-claim'
import { TASK_FULL_INCLUDE } from '@/lib/task-query-utils'
import { broadcastServerTaskMove } from '@/services/task-move-broadcast'

const log = createLogger('task-attention')

/** What the target lookup reads; spread into a task select. */
export const ATTENTION_TARGET_SELECT = {
  creatorId: true,
  lists: {
    select: {
      ownerId: true,
      orchestrationPolicy: true,
      agentClaimRequired: true,
      project: { select: { ownerId: true, orchestrationPolicy: true } },
    },
  },
} as const

export interface AttentionTargetTask {
  creatorId: string | null
  lists: Array<{
    ownerId: string | null
    orchestrationPolicy?: unknown
    project?: { ownerId: string | null; orchestrationPolicy?: unknown } | null
  }>
}

const overrideOf = (value: unknown) => {
  const parsed = parsePolicyOverride(value)
  return parsed.ok ? parsed.value : null
}

/**
 * Who a stuck task goes back to: the escalation target of its board's orchestration policy (the
 * Waiting lane's R4 write), which with no policy is the list owner. A board in a project comes
 * first, since that is where a policy lives. Null when the task is on no list anyone owns.
 */
export function attentionTargetFor(task: AttentionTargetTask): string | null {
  const list = task.lists.find(l => l.project) ?? task.lists[0]
  if (!list) return null
  const owner = list.ownerId ?? list.project?.ownerId ?? task.creatorId ?? ''
  if (!owner) return null
  const answer = effectiveOrchestrationPolicy({ project: overrideOf(list.project?.orchestrationPolicy), list: overrideOf(list.orchestrationPolicy) })
  const policy: OrchestrationPolicy = answer.ok ? answer.value : defaultOrchestrationPolicy()
  return escalateTo(policy, owner, task.creatorId).notify[0] ?? null
}

/** The assignees an escalated task carries: the target first, then whoever else was on it. */
export function escalatedAssigneeIds(targetId: string, others: readonly string[]): string[] {
  return [targetId, ...others.filter(id => id !== targetId)]
}

/**
 * The attention columns an update writes: cleared when it ends attention, then set to
 * `agent_question` when an agent hands the task to a person (ADEV-505). Called with the settled `data`.
 */
export async function attentionWriteFor(
  existing: { attentionReason?: string | null; assigneeId?: string | null; statusRole?: string | null },
  data: Record<string, unknown>,
  actorType: 'user' | 'agent',
  actorId?: string,
): Promise<Record<string, unknown>> {
  const clear = attentionClearFor(existing, data)
  if (typeof data.assigneeId !== 'string' || !data.assigneeId) return clear
  if (actorType === 'agent' && data.statusRole !== null && data.statusRole !== 'ready') return clear
  const assignee = await prisma.user.findUnique({ where: { id: data.assigneeId }, select: { isAIAgent: true } })
  return {
    ...clear,
    ...attentionSetFor(data, { actorIsAgent: actorType === 'agent', assigneeIsPerson: assignee?.isAIAgent === false, actorId, existing }),
  }
}

/**
 * Tell the person a task now waits on (ADEV-792): a web push naming who is waiting and the first
 * line of the question, opening the task. The bell row is the update's own `assigned` one
 * (hand-back) or `recordEscalation`'s, so this adds only the push. Never the person who just
 * acted, never an agent, and it honours the user's push preference. Best-effort.
 */
export async function pushWaitingOnPerson(args: AssignmentPush): Promise<boolean> {
  return pushAssignment(args, true)
}

interface AssignmentPush { taskId: string; targetId: string; actorId: string | null }

/** The push beside an `assigned` row, in its words: who assigned it, or with `waiting` what they ask (ADEV-1701). */
export async function pushAssignment({ taskId, targetId, actorId }: AssignmentPush, waiting = false): Promise<boolean> {
  if (!targetId || targetId === actorId) return false
  try {
    if (!(await wantsPush(targetId, 'assigned'))) return false
    const [task, actor] = await Promise.all([
      prisma.task.findUnique({
        where: { id: taskId },
        select: {
          title: true,
          identifier: true,
          lists: { select: { id: true } },
          comments: { where: { ...(actorId ? { authorId: actorId } : {}), systemEventType: null }, orderBy: { createdAt: 'desc' }, take: 1, select: { content: true } },
        },
      }),
      actorId ? prisma.user.findUnique({ where: { id: actorId }, select: { id: true, name: true, email: true, isAIAgent: true } }) : null,
    ])
    if (!task) return false
    const actorName = actor && await actorNameOn(actor, (task.lists ?? []).map(list => list.id))
    const comment = waiting && actorId ? task.comments[0]?.content : null
    const { PushNotificationService } = await import('@/lib/push-notification-service')
    await new PushNotificationService().sendLocalizedNotification(targetId, (t, _locale, bell) => ({
      ...notificationCopy({ t, bell }, { kind: 'assigned', waiting, actorName, task, comment }),
      data: { taskId, action: waiting ? 'waiting_on_you' : 'task_assigned', url: `/tasks/${taskId}` },
      icon: brandIconUrl({ kind: 'icon', size: 192 }),
      badge: brandIconUrl({ kind: 'icon', size: 72 }),
    }))
    return true
  } catch (err) {
    log.error({ err, taskId }, 'Failed to push an assignment')
    return false
  }
}

/** An update that newly set `agent_question` on a task handed to a person pushes once; any other write does not. True when it pushed. */
export async function pushIfHandedBack(
  before: { attentionAt?: Date | string | null },
  after: { id: string; assigneeId?: string | null; attentionReason?: string | null; attentionAt?: Date | string | null },
  actorId: string,
): Promise<boolean> {
  const at = (value: Date | string | null | undefined) => new Date(value ?? 0).getTime()
  if (after.attentionReason !== 'agent_question' || !after.assigneeId || at(after.attentionAt) === at(before.attentionAt)) return false
  return pushWaitingOnPerson({ taskId: after.id, targetId: after.assigneeId, actorId })
}

/**
 * The trail an escalation leaves once its row is written: the board move and the assignment in
 * the task's history, and a notification for the person it now sits with. The assignment is
 * recorded as made by the agent that held the task, so "Reply, Reassign & Ready"
 * (lib/reply-hand-back.ts) sends it straight back to that agent. Best-effort, as every trail is.
 */
export async function recordEscalation(args: {
  taskId: string
  targetId: string
  fromStatusRole: string | null
  /** The Inbox unless given; a merge card's handover stays in Ready (ADEV-1716). */
  toStatusRole?: string | null
  formerAssigneeId: string | null
  /** The agent asking, when the task was not assigned to it. */
  actorId?: string
  reason: TaskAttentionReason
}): Promise<void> {
  const { taskId, targetId, fromStatusRole, toStatusRole = null, formerAssigneeId, reason } = args
  const actorId = args.actorId ?? formerAssigneeId
  const events: TaskEventInput[] = [
    ...(fromStatusRole === toStatusRole ? [] : [{ kind: 'status_changed' as const, from: fromStatusRole, to: toStatusRole }]),
    { kind: 'assigned', from: formerAssigneeId, to: targetId },
  ]
  await recordTaskEvents({ taskId, actorId, actorType: 'system', events })
  await persistNotifications({
    targets: [{ userId: targetId, kind: 'assigned' }],
    context: { taskId, actorId },
    dedupeKey: `attention:${taskId}:${reason}:${Date.now()}`,
  })
  await pushWaitingOnPerson({ taskId, targetId, actorId })
  // Every open board moves the card now, not at the next sync (ADEV-503 review).
  try {
    const task = await prisma.task.findUnique({ where: { id: taskId }, include: TASK_FULL_INCLUDE })
    if (task) await broadcastServerTaskMove(task, actorId)
  } catch (err) {
    log.error({ err, taskId }, 'Failed to announce an escalated task')
  }
}

/**
 * Agents hit the wake cap on this task: two of them are answering each other and nobody is
 * deciding anything. An open task that sits with an agent (or with nobody) and is on the board is
 * moved to the Inbox for a person. One that a person already holds, or that is already in the
 * Inbox, is left alone: it is in front of someone.
 */
export async function escalateWakeCappedTask(taskId: string, now: Date = new Date()): Promise<boolean> {
  try {
    const task = await prisma.task.findUnique({
      where: { id: taskId },
      select: {
        id: true, completed: true, statusRole: true, assigneeId: true, assigneeIds: true,
        assignee: { select: { isAIAgent: true } },
        ...ATTENTION_TARGET_SELECT,
      },
    })
    if (!task || task.completed || task.statusRole === null) return false
    if (task.assigneeId && !task.assignee?.isAIAgent) return false
    // Finished work awaiting its deploy, merge or build is not stuck, as in the lease sweep (ADEV-266).
    const comments = await prisma.comment.findMany({
      where: { taskId: task.id },
      select: { content: true, createdAt: true, systemEventType: true },
    })
    if (hasCurrentHandoffMarker(comments)) return false
    const targetId = attentionTargetFor(task)
    if (!targetId) return false

    const reason: TaskAttentionReason = 'agent_wake_capped'
    const moved = await prisma.$transaction(async tx => {
      const written = await tx.task.updateMany({
        where: { id: task.id, completed: false, statusRole: task.statusRole, assigneeId: task.assigneeId },
        data: {
          statusRole: null,
          assigneeId: targetId,
          assigneeIds: escalatedAssigneeIds(targetId, task.assigneeIds.filter(id => id !== task.assigneeId)),
          claimLeaseExpiresAt: null, claimHeartbeatAt: null, claimHolderId: null, claimWorkerId: null, ...CLAIM_ORIGIN_CLEARED,
          attentionReason: reason,
          attentionAt: now,
        },
      })
      if (written.count !== 1) return false
      await tx.comment.create({ data: { taskId: task.id, authorId: null, content: escalationComment(reason) } })
      return true
    })
    if (!moved) return false
    await recordEscalation({ taskId: task.id, targetId, fromStatusRole: task.statusRole, formerAssigneeId: task.assigneeId, reason })
    return true
  } catch (err) {
    log.error({ err, taskId }, 'Failed to escalate a wake-capped task')
    return false
  }
}
