import {
  type FixallClaimRequest,
  buildAtomicFixallClaimWhere,
  buildFixallClaimData,
  fixallClaimAgentEmail,
  handedOffParkComment,
  handoffAwaitingOwner,
  ownerMustApproveComment,
  type HandoffForOwner,
  openPullRequestCarryingTask,
  openPullRequestParkComment,
  nativeCopilotClaimMarker,
  redoClaimComment,
  pendingHandoff,
} from "@/lib/fixall-claim"
import { latestHandoff, type Handoff } from '@/lib/handoff-markers'
import { MERGE_APPROVAL_REQUEST } from '@/lib/merge-approval'
import { agentLocalPart, personalClaimant } from '@/lib/custom-agents/agents-of-kind'
import { prisma } from "@/lib/prisma"
import { routingRefusal } from '@/services/orchestration-policy.service'
import { recordAgentHeartbeat } from '@/services/agent-presence.service'
import { postClaimOriginComment } from '@/services/agent-claim-origin.service'
import { showWorkingOnComment } from '@/lib/agent-comment-working'
import { pendingAgentHandback } from '@/lib/agent-handback'
import { DOING_STATUS_ROLE, READY_STATUS_ROLE } from '@/lib/task-status'
import type { Prisma } from '@prisma/client'
import type { RuntimeBindingDenial } from '@/lib/ai/runtime-binding-resolver'
import { denyUnsupportedBoundTransport, gateBoundClaim, runFencedClaim } from '@/lib/runtime-binding/claim-fence'

export type FixallClaimResult =
  | { status: "claimed"; assigneeEmail: string }
  | { status: "agent-unavailable" }
  | { status: "conflict" }
  /** Finished work already waits for this deploy or merge, so the claim was refused and it was parked. */
  | { status: "handed-off"; handoff: Handoff }
  /** Somebody other than the board's owner approved its merge card, so it went back to the owner (ADEV-1716). */
  | { status: "owner-must-approve"; handoff: Handoff }
  /** An open PR already carries this task, so the claim was refused and it was parked (ADEV-480). */
  | { status: "pr-open"; number: number | null }
  /** The board's orchestration policy does not let this agent take unassigned work (ADEV-36). */
  | { status: "policy-denied"; reason: string; message: string }
  /** A bound board refused this claim (AWTD-1669). Never a fall-back. */
  | { status: "binding-denied"; denial: RuntimeBindingDenial }

/** Who is claiming, beyond the agent: the authenticated runtime and person (AWTD-1669). */
export interface FixallClaimContext {
  /** The caller's OAuth client id; null for any other authentication. */
  principal?: string | null
  actorUserId?: string
}

type ClaimWrite = (db: Prisma.TransactionClient) => Promise<FixallClaimResult>

/**
 * Take a task for the harness that asked, in ONE conditional update.
 *
 * The identity comes from the claim rather than a constant: a Claude Code loop
 * claiming as Copilot would hand its own work to a different harness, which is
 * why the local loops could not use this endpoint at all before.
 *
 * Exclusivity lives in the pairing of `buildAtomicFixallClaimWhere` (requires
 * Ready) with `buildFixallClaimData` (writes Doing) — see the comment on the
 * latter. `updateMany` reports how many rows matched, so a count of 0 is a
 * genuine "someone else got there first" rather than an error to retry.
 */
export async function claimFixallTask(
  taskId: string,
  claim: FixallClaimRequest,
  context: FixallClaimContext = {},
): Promise<FixallClaimResult> {
  const result = await claimFixallTaskOnce(taskId, claim, context)
  // A loop's claim is a sign of life on the board (ADEV-570): the fleet heartbeat reads it from
  // the agent roster, as it does for /claim. A pause hands the task to nobody, so it is not one.
  // recordAgentHeartbeat never throws.
  if (result.status === 'claimed' && claim.action !== 'pause') {
    const agent = await prisma.user.findUnique({ where: { email: result.assigneeEmail }, select: { id: true } })
    if (agent) {
      await recordAgentHeartbeat({ agentId: agent.id, taskId })
      // Which device and session picked it up (ADEV-676). Never throws.
      await postClaimOriginComment({ taskId, agentId: agent.id, origin: claim })
      // Never throws (ADEV-1311). The heartbeat sidecar renews over /claim, which keeps it going.
      await showWorkingOnComment(taskId, agent.id)
    }
  }
  return result
}

async function claimFixallTaskOnce(
  taskId: string,
  claim: FixallClaimRequest,
  context: FixallClaimContext,
): Promise<FixallClaimResult> {
  // Their own Claude when the task is that agent's (ADEV-1378), else the shared one.
  const own = context.actorUserId
    ? await personalClaimant({ userId: context.actorUserId, mailbox: claim.agent, taskId, handbackCommentId: claim.resume?.handbackCommentId })
    : null
  const expectedEmail = own?.email ?? fixallClaimAgentEmail(claim.agent)
  const agent = await prisma.user.findUnique({
    where: { email: expectedEmail },
    select: { id: true, email: true, isAIAgent: true, isActive: true },
  })
  if (
    !agent ||
    agent.email.toLowerCase() !== expectedEmail.toLowerCase() ||
    !agent.isAIAgent ||
    !agent.isActive
  ) {
    return { status: "agent-unavailable" }
  }

  // The runtime-binding pilot (AWTD-1669). Off, or on an unbound task, this is
  // `legacy` with no query, and every write below runs exactly as before. On a
  // bound task every write goes through the capacity fence instead.
  const principal = context.principal ?? null
  const actorUserId = context.actorUserId ?? agent.id
  const operation = `claim-fixall:${claim.action}`
  const gateInput = {
    taskId,
    agentEmail: agent.email,
    executionBoardId: claim.listId ?? claim.resume?.listId ?? null,
    principal,
  }
  const binding = await gateBoundClaim(gateInput, { actorUserId, operation })
  if (binding.kind === 'denied') return { status: 'binding-denied', denial: binding.denial }
  if (binding.kind === 'bound' && claim.nativeDispatch) {
    return {
      status: 'binding-denied',
      denial: await denyUnsupportedBoundTransport(binding.plan, gateInput, { actorUserId, operation }),
    }
  }
  const legacyClient = prisma as unknown as Prisma.TransactionClient
  /** A single write: legacy runs it on the client as before; bound runs it fenced. */
  const write = (fn: ClaimWrite, takesCapacity = true) =>
    binding.kind === 'bound' ? fenced(fn, takesCapacity) : fn(legacyClient)
  /** A transactional write: legacy keeps its own $transaction; bound runs inside the fence's. */
  const transact = (fn: ClaimWrite, takesCapacity = true) =>
    binding.kind === 'bound' ? fenced(fn, takesCapacity) : prisma.$transaction(fn)
  const fenced = async (fn: ClaimWrite, takesCapacity: boolean): Promise<FixallClaimResult> => {
    if (binding.kind !== 'bound') return fn(legacyClient)
    const outcome = await runFencedClaim({
      plan: binding.plan,
      gate: gateInput,
      actorUserId,
      operation,
      takesCapacity,
      write: fn,
      started: result => takesCapacity && result.status === 'claimed',
    })
    if (outcome.kind === 'denied') return { status: 'binding-denied', denial: outcome.denial }
    return outcome.kind === 'stale' ? { status: 'conflict' } : outcome.value
  }

  if (claim.action === 'resume') {
    const expected = claim.resume
    if (!expected) return { status: 'conflict' }
    const task = await prisma.task.findUnique({
      where: { id: taskId },
      select: {
        completed: true, statusRole: true, assigneeId: true, updatedAt: true,
        assignee: { select: { isAIAgent: true } }, lists: { select: { id: true } },
        comments: { orderBy: { createdAt: 'desc' }, take: 100,
          select: { id: true, authorId: true, content: true, createdAt: true, updatedAt: true,
            author: { select: { isAIAgent: true } } } },
      },
    })
    const actual = task && pendingAgentHandback({ task, agentId: agent.id, mailbox: claim.agent, listId: expected.listId })
    if (!actual || Object.keys(expected).some(key =>
      expected[key as keyof typeof expected] !== actual[key as keyof typeof actual])) return { status: 'conflict' }
    return write(async db => {
      const result = await db.task.updateMany({
        where: {
          // A handback sits in the Inbox (no status), assigned to the person (R4).
          id: taskId, completed: false, statusRole: null,
          assigneeId: expected.assigneeId, updatedAt: task.updatedAt,
          lists: { some: { id: expected.listId } },
          AND: [
            { OR: [{ dueDateTime: null }, { dueDateTime: { lte: new Date() } }] },
            { comments: { none: { updatedAt: { gt: new Date(expected.commentWatermark) } } } },
            ...task.comments.filter(comment => [expected.handbackCommentId, expected.replyCommentId].includes(comment.id))
              .map(comment => ({ comments: { some: {
                id: comment.id, authorId: comment.authorId, content: comment.content, updatedAt: comment.updatedAt,
              } } })),
          ],
        },
        // A resume takes the task out of the Inbox: whatever put it in front of a person is over.
        data: { ...buildFixallClaimData({ agentId: agent.id, claim }), attentionReason: null, attentionAt: null },
      })
      return result.count === 1 ? { status: 'claimed', assigneeEmail: agent.email } : { status: 'conflict' }
    })
  }

  // Taking a task nobody assigned is the routing question (ADEV-36); one assigned to this
  // agent was routed by whoever assigned it.
  const unassigned = await prisma.task.findUnique({ where: { id: taskId }, select: { assigneeId: true } })
  if (unassigned && !unassigned.assigneeId) {
    const refusal = await routingRefusal(taskId, own ? agentLocalPart(own) : claim.agent)
    if (refusal) return { status: 'policy-denied', ...refusal }
  }

  if (claim.nativeDispatch) {
    const nativeDispatch = claim.nativeDispatch
    const listId = claim.listId
    if (!listId) return { status: 'conflict' }
    return transact(async (tx): Promise<FixallClaimResult> => {
      const result = await tx.task.updateMany({
        where: buildAtomicFixallClaimWhere({ taskId, agentId: agent.id, claim, now: new Date() }),
        data: buildFixallClaimData({ agentId: agent.id, claim }),
      })
      if (result.count !== 1) return { status: 'conflict' }
      await tx.comment.create({ data: {
        taskId, authorId: agent.id,
        content: nativeCopilotClaimMarker(listId, taskId, nativeDispatch),
      } })
      return { status: 'claimed', assigneeEmail: agent.email }
    })
  }

  /** Refuse the claim and hand the task to the board's owner, in Ready, with the card to answer. */
  const giveToOwner = async (
    task: { assigneeId: string | null; assigneeIds: string[] },
    forOwner: HandoffForOwner,
  ): Promise<FixallClaimResult> => {
    const { ownerId, handoff } = forOwner
    // Loaded here: it brings the push and broadcast stack, which an ordinary claim never needs.
    const { escalatedAssigneeIds, recordEscalation } = await import('@/services/task-attention.service')
    const result = await transact(async (tx): Promise<FixallClaimResult> => {
      const given = await tx.task.updateMany({
        where: {
          id: taskId, completed: false, statusRole: READY_STATUS_ROLE,
          OR: [{ assigneeId: null }, { assigneeId: agent.id }],
        },
        data: {
          assigneeId: ownerId,
          assigneeIds: escalatedAssigneeIds(ownerId, (task.assigneeIds ?? []).filter(id => id !== agent.id)),
          attentionReason: 'agent_question',
          attentionAt: new Date(),
        },
      })
      if (given.count !== 1) return { status: 'conflict' }
      await tx.comment.create({ data: { taskId, authorId: agent.id, type: 'MARKDOWN', content: ownerMustApproveComment(forOwner) } })
      return { status: 'owner-must-approve', handoff }
    }, false)
    if (result.status === 'owner-must-approve') {
      await recordEscalation({
        taskId, targetId: ownerId, actorId: agent.id, formerAssigneeId: task.assigneeId,
        fromStatusRole: READY_STATUS_ROLE, toStatusRole: READY_STATUS_ROLE, reason: 'agent_question',
      })
    }
    return result
  }

  // A handoff somebody asked to have redone: claimable, but the claim marks the
  // new attempt so the old marker stops reading as finished work.
  let redoOf: string | null = null
  if (claim.action === 'ready') {
    const task = await prisma.task.findUnique({
      where: { id: taskId },
      select: {
        assigneeId: true,
        assigneeIds: true,
        lists: { select: { id: true, ownerId: true } },
        comments: { orderBy: { createdAt: 'desc' }, take: 100, select: {
          authorId: true, content: true, createdAt: true, remoteNodeId: true, author: { select: { isAIAgent: true } },
        } },
      },
    })
    // An approved merge card keeps the handoff only for a task this agent may hold (ADEV-1389).
    // Parked in Doing under its owner, the ship bot would neither hand it back nor land it.
    const holdable = task && (task.assigneeId ?? agent.id) === agent.id
    const handoff = task
      ? pendingHandoff(task.comments, holdable ? { assignee: { id: agent.id }, lists: task.lists } : undefined)
      : null
    // A "Land it" from somebody who does not own the board approves nothing and asks for no redo
    // (ADEV-1716): the work stays handed off, and the owner gets the question back.
    const forOwner = task && !handoff && holdable ? handoffAwaitingOwner(task.comments, task.lists) : null
    if (task && forOwner) return giveToOwner(task, forOwner)
    // The owner holds it with that card open. In Doing under them nothing could land it.
    if (handoff && !holdable && task?.comments[0]?.content?.includes(MERGE_APPROVAL_REQUEST)) return { status: 'conflict' }
    redoOf = task && !handoff ? latestHandoff(task.comments)?.sha ?? null : null
    if (handoff) {
      // Put it back rather than only refusing: left in Ready, every run would
      // wake for it and be refused again. Finished work awaiting its deploy or merge
      // stays in Doing (R6). Someone else's assignment is left as it is, but a task nobody
      // holds goes to the claiming agent: the note below repeats the marker in its name, and the
      // ship bot lands a handoff only when its assignee wrote the newest marker. A lease-expiry
      // release had left ADEV-452 unassigned, and its green PR was held for hours (ADEV-468).
      // Parking ends no run and starts none, so it takes no capacity.
      return transact(async (tx): Promise<FixallClaimResult> => {
        const parked = await tx.task.updateMany({
          where: { id: taskId, completed: false, statusRole: READY_STATUS_ROLE },
          data: { statusRole: DOING_STATUS_ROLE },
        })
        if (parked.count === 1) {
          await tx.task.updateMany({ where: { id: taskId, assigneeId: null }, data: { assigneeId: agent.id } })
          await tx.comment.create({ data: { taskId, authorId: agent.id, content: handedOffParkComment(handoff) } })
        }
        return { status: 'handed-off', handoff }
      }, false)
    }
    // ADEV-480: an open PR already carries the fix. Park it like a handoff, so a second agent
    // does not build it again and the task does not wake every run from Ready.
    const openPr = task && !redoOf ? openPullRequestCarryingTask(task.comments) : null
    if (openPr) {
      return transact(async (tx): Promise<FixallClaimResult> => {
        const parked = await tx.task.updateMany({
          where: { id: taskId, completed: false, statusRole: READY_STATUS_ROLE },
          data: { statusRole: DOING_STATUS_ROLE },
        })
        if (parked.count === 1) {
          await tx.task.updateMany({ where: { id: taskId, assigneeId: null }, data: { assigneeId: agent.id } })
          await tx.comment.create({ data: { taskId, authorId: agent.id, content: openPullRequestParkComment(openPr.number) } })
        }
        return { status: 'pr-open', number: openPr.number }
      }, false)
    }
  }

  if (redoOf) {
    const previous = redoOf
    return transact(async (tx): Promise<FixallClaimResult> => {
      const claimed = await tx.task.updateMany({
        where: buildAtomicFixallClaimWhere({ taskId, agentId: agent.id, claim, now: new Date() }),
        data: buildFixallClaimData({ agentId: agent.id, claim }),
      })
      if (claimed.count !== 1) return { status: 'conflict' }
      await tx.comment.create({ data: { taskId, authorId: agent.id, content: redoClaimComment(previous) } })
      return { status: 'claimed', assigneeEmail: agent.email }
    })
  }

  // A pause parks the agent's own run in the Inbox: it frees capacity, never takes it.
  return write(async db => {
    const result = await db.task.updateMany({
      where: buildAtomicFixallClaimWhere({
        taskId,
        agentId: agent.id,
        claim,
        now: new Date(),
      }),
      data: buildFixallClaimData({ agentId: agent.id, claim }),
    })

    return result.count === 1
      ? { status: "claimed", assigneeEmail: agent.email }
      : { status: "conflict" }
  }, claim.action !== 'pause')
}
