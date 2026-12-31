/**
 * Handoff as a command (AWTD-1686): file the other half of a task on another list, and get the
 * task back when that half is done.
 *
 * Before this, handing work to another board was a convention — a create on the other list, maybe
 * a blocker, maybe not — and adding a blocker unassigns the source (Waiting rule R2), so when the
 * other half completed the source woke to Ready with nobody on it. The agent that started the work
 * lost it unless its queue happened to read unassigned tasks.
 *
 * WHAT a handoff writes is astrid-core's Waiting rule R8 (`waitingHandoff`, lib/waiting-rules.ts):
 * the half is born in Ready; the source enters Waiting on it, unassigned as any entry is, and the
 * plan names who held it. This module only applies that plan, out of the existing pieces:
 *
 * 1. `createTaskWithSideEffects` creates the half — it is also the target list's permission check
 *    (a list the caller may not add to refuses the create, and nothing else is written).
 * 2. `attachBlocker` links it as the source's blocker.
 * 3. `applyHandoffToSource` moves the source and remembers the holder in
 *    `Task.handoffReturnAssigneeId`; the wake paths in services/task-dependency.service.ts give the
 *    source back to that holder when the half completes (R8's `assignee: "return"`).
 *
 * Write access to the SOURCE is the caller's to check (the route does, as the blocker route does).
 */

import type { AnalyticsClient, AnalyticsPlatformValue } from '@/lib/analytics-events'
import { createLogger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { HANDOFF_REQUEST_EVENT } from '@/lib/handoff-origin'
import { listsShownTo } from '@/lib/hidden-task-lists'
import { renderLocale, loadMessages } from '@/lib/i18n/user-locale'
import { WAITING_STATUS_ROLE } from '@/lib/task-status'
import { waitingHandoff, HANDOFF_SOURCE_DONE } from '@/lib/waiting-rules'
import { everyReaderCanOpen } from '@/services/task-access'
import { applyHandoffToSource, attachBlocker } from '@/services/task-dependency.service'
import { loadWaitingBlockers } from '@/services/task-waiting'
import { createTaskWithSideEffects, type CreatedTask } from '@/services/task.service'

const log = createLogger('services.task-handoff')

export interface HandoffInput {
  /** The task being handed off, already resolved to its id. */
  sourceTaskId: string
  /** The list the other half is filed on. */
  targetListId: string
  title: string
  description?: string | null
  priority?: number
  /** The half's assignee. Omitted: unassigned, so the target board's queue picks it up. */
  assigneeId?: string | null
  /** Whose permissions the writes use (the authenticated caller); creator of the half. */
  actorId: string
  /** Who signs the link and the move on the activity lines — an agent writing with its owner's credentials. Defaults to `actorId`. */
  authorId?: string
  actorType?: 'user' | 'agent'
  platform?: AnalyticsPlatformValue
  /** The whole client (build, unknown agent) for the half's TASK_CREATED event. */
  analyticsClient?: AnalyticsClient
  now?: Date
}

export type HandoffResult =
  | {
      ok: true
      half: CreatedTask
      source: { id: string; statusRole: string | null; assigneeId: string | null }
      /** Who gets the source back when the half is done; null when nobody held it. */
      returnAssigneeId: string | null
    }
  | { ok: false; status: 400 | 403 | 404 | 409 | 422 | 429 | 502 | 503; error: string; code?: string }

/** The refusal sentence for a finished source, in the caller's language (i18n `waiting.handoff.sourceDone`). */
async function sourceDoneMessage(userId: string): Promise<string> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { locale: true } }).catch(() => null)
  const [messages, english] = await Promise.all([loadMessages(renderLocale(user?.locale)), loadMessages(renderLocale(null))])
  return messages.waiting?.handoff?.sourceDone ?? english.waiting.handoff.sourceDone
}

/**
 * The server's proof of who asked (ADEV-557): a system comment on the half, written from the
 * source's own row and the signer's, never from the caller's description. `loadRequestedFrom`
 * (lib/handoff-origin.ts) reads it back together with the blocker link.
 *
 * It is stored once and read by everybody on the half, so it names the source only when all of
 * them can open it (ADEV-1635). `requestedFrom` still names it to each reader who can.
 */
async function stampHandoffRequest(args: {
  halfId: string
  source: { id: string; identifier: string | null; title: string; lists: Array<{ name: string }> }
  signerId: string
  localeUserId: string
}): Promise<void> {
  const [signer, user, readableByAll] = await Promise.all([
    prisma.user.findUnique({ where: { id: args.signerId }, select: { name: true, email: true } }).catch(() => null),
    prisma.user.findUnique({ where: { id: args.localeUserId }, select: { locale: true } }).catch(() => null),
    everyReaderCanOpen({ taskId: args.halfId, otherTaskId: args.source.id }),
  ])
  const wording = readableByAll ? 'requested' : 'requestedPrivately'
  const [messages, english] = await Promise.all([loadMessages(renderLocale(user?.locale)), loadMessages(renderLocale(null))])
  const template: string = messages.waiting?.handoff?.[wording] ?? english.waiting.handoff[wording]
  const values: Record<string, string> = {
    identifier: args.source.identifier ?? '',
    title: args.source.title,
    list: args.source.lists[0]?.name ?? '',
    by: signer?.name || signer?.email || args.signerId,
  }
  const content = template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match)
  await prisma.comment.create({
    data: { taskId: args.halfId, authorId: null, content, type: 'MARKDOWN', systemEventType: HANDOFF_REQUEST_EVENT },
  })
}

export async function handoffTask(input: HandoffInput): Promise<HandoffResult> {
  const { sourceTaskId, targetListId, actorId, actorType = 'user', platform, analyticsClient, now = new Date() } = input
  const authorId = input.authorId ?? actorId

  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (!title) return { ok: false, status: 400, error: 'title is required' }
  if (typeof targetListId !== 'string' || !targetListId.trim()) return { ok: false, status: 400, error: 'targetListId is required' }

  const source = await prisma.task.findUnique({
    where: { id: sourceTaskId },
    select: {
      id: true,
      statusRole: true,
      dueDateTime: true,
      isAllDay: true,
      assigneeId: true,
      completed: true,
      handoffReturnAssigneeId: true,
      identifier: true,
      title: true,
      lists: { select: { id: true, name: true } },
    },
  })
  if (!source) return { ok: false, status: 404, error: 'Task not found' }

  const plan = waitingHandoff(source, await loadWaitingBlockers(source.id), source.handoffReturnAssigneeId, now)
  if (!plan.ok) {
    return { ok: false, status: 409, error: await sourceDoneMessage(actorId), code: HANDOFF_SOURCE_DONE }
  }

  // The half first: it is the target list's permission check, and a refusal writes nothing.
  const created = await createTaskWithSideEffects({
    input: {
      title,
      description: input.description ?? '',
      priority: input.priority,
      listIds: [targetListId.trim()],
      assigneeId: input.assigneeId ?? null,
      statusRole: plan.value.half.statusRole,
    },
    actorId,
    platform,
    analyticsClient,
    requireAssigneeListMembership: true,
    // The half's wake is the receiving agent's (AWTD-1695); the agent handing off is who caused it.
    wakeActor: { id: authorId, type: actorType },
  })
  if (!created.ok) return created
  const half = created.task

  await attachBlocker({ taskId: source.id, blockingTaskId: half.id, userId: authorId, actorType })
  // Named by a list the person handing it off can open, never one they were not told of (ADEV-1623).
  const lists = await listsShownTo(actorId, source.lists)
  await stampHandoffRequest({ halfId: half.id, source: { ...source, lists }, signerId: authorId, localeUserId: actorId })

  const { source: write, returnAssigneeId } = plan.value
  if (write.transition === 'enter') {
    const moved = await applyHandoffToSource({
      taskId: source.id,
      from: source.statusRole ?? null,
      to: WAITING_STATUS_ROLE,
      clearAssignee: write.assignee === 'clear',
      formerAssigneeId: source.assigneeId,
      returnAssigneeId,
      actorId: authorId,
      actorType,
    })
    if (!moved) {
      // Somebody moved the source between the read and the write. The half and its link stand —
      // the source waits on it by whatever lane it is in now — but nothing is remembered.
      log.warn({ taskId: source.id }, 'handoff: the source moved before it could be parked in Waiting')
    }
  } else if (returnAssigneeId !== source.handoffReturnAssigneeId) {
    // Already waiting (R8 `stay`): it keeps its lane, and its holder is (still) remembered.
    await prisma.task.update({ where: { id: source.id }, data: { handoffReturnAssigneeId: returnAssigneeId } })
  }

  const after = await prisma.task.findUnique({
    where: { id: source.id },
    select: { id: true, statusRole: true, assigneeId: true },
  })
  return {
    ok: true,
    half,
    source: after ?? { id: source.id, statusRole: source.statusRole, assigneeId: source.assigneeId },
    returnAssigneeId,
  }
}
