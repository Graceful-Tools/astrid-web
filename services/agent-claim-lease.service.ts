/**
 * Expired agent claim leases (AWTD-1688, docs/AGENT_CLAIM_API.md).
 *
 * A claim through POST /api/v1/tasks/:id/claim carries a lease its holder
 * renews with `heartbeat`. When a run dies the heartbeats stop, the lease runs
 * out, and this returns the task to Ready with a comment saying why. A task whose
 * lease expires again with no person's word in between goes to the Inbox instead,
 * for the board's escalation target (docs/specs/STUCK_TASK_ESCALATION.md). It replaces,
 * for leased claims, what the repo-local stale-Doing sweep
 * (scripts/release-stuck-doing.ts) guessed from idleness.
 *
 * Runs on the existing five-minute waiting-settle cron (vercel.json); no
 * scheduler of its own. The rules are `decideExpiredLease` in
 * lib/agent-task-claim.ts; this is the I/O.
 */
import { prisma } from '@/lib/prisma'
import { CLAIM_ORIGIN_CLEARED } from '@/lib/tasks/v1-task-working'
import { DOING_STATUS_ROLE, READY_STATUS_ROLE } from '@/lib/task-status'
import { decideExpiredLease, expiredLeaseComment, hasCurrentHandoffMarker } from '@/lib/agent-task-claim'
import { wakeAgentsForTaskWrite } from '@/lib/agent-wake'
import { escalationComment, leaseExpiriesWithoutProgress } from '@/lib/task-attention'
import { ATTENTION_TARGET_SELECT, attentionTargetFor, escalatedAssigneeIds, recordEscalation } from '@/services/task-attention.service'

/** One cron tick's ceiling; the rest wait five minutes for the next. */
const EXPIRED_LEASE_BATCH = 200

export interface ExpiredLeaseReport {
  scanned: number
  /** Back to Ready, with a comment. */
  released: number
  /** The task had moved on; only the lease was cleared. */
  cleared: number
  /** Stalled once too often: to the Inbox, assigned to a person. */
  escalated: number
}

export async function expireAgentClaimLeases(options: { now?: Date; limit?: number } = {}): Promise<ExpiredLeaseReport> {
  const now = options.now ?? new Date()
  const due = await prisma.task.findMany({
    where: { claimLeaseExpiresAt: { lte: now } },
    orderBy: { claimLeaseExpiresAt: 'asc' },
    take: options.limit ?? EXPIRED_LEASE_BATCH,
    select: {
      id: true,
      statusRole: true,
      completed: true,
      assigneeId: true,
      assigneeIds: true,
      updatedAt: true,
      claimLeaseExpiresAt: true,
      claimHeartbeatAt: true,
      claimHolderId: true,
      claimWorkerId: true,
      ...ATTENTION_TARGET_SELECT,
    },
  })

  const report: ExpiredLeaseReport = { scanned: due.length, released: 0, cleared: 0, escalated: 0 }
  const noLease = { claimLeaseExpiresAt: null, claimHeartbeatAt: null, claimHolderId: null, claimWorkerId: null, ...CLAIM_ORIGIN_CLEARED }

  for (const task of due) {
    const expiredAt = task.claimLeaseExpiresAt
    if (!expiredAt) continue
    // ADEV-266: finished work awaiting its deploy or merge stays in Doing, assigned.
    const comments = task.statusRole === DOING_STATUS_ROLE && !task.completed
      ? await prisma.comment.findMany({
          where: { taskId: task.id },
          select: { content: true, createdAt: true, systemEventType: true, authorId: true, author: { select: { isAIAgent: true } } },
        })
      : []
    const decision = decideExpiredLease({
      ...task,
      enrolled: task.lists.some(list => list.agentClaimRequired),
      awaitingHandoff: hasCurrentHandoffMarker(comments),
      priorExpiries: leaseExpiriesWithoutProgress(comments),
    })
    // Every write is conditional on the lease being the one read: a heartbeat
    // that lands between the read and the write renews it, and wins.
    if (decision.kind === 'clear') {
      const cleared = await prisma.task.updateMany({
        where: { id: task.id, claimLeaseExpiresAt: expiredAt },
        // Not an edit of the task: its updatedAt stays.
        data: { ...noLease, updatedAt: task.updatedAt },
      })
      report.cleared += cleared.count
      continue
    }

    // Stalled once too often: a person gets it. With nobody to give it to, it is released as before.
    const targetId = decision.kind === 'escalate' ? attentionTargetFor(task) : null
    if (decision.kind === 'escalate' && targetId) {
      const expiries = leaseExpiriesWithoutProgress(comments) + 1
      const escalated = await prisma.$transaction(async tx => {
        const moved = await tx.task.updateMany({
          where: {
            id: task.id,
            completed: false,
            statusRole: DOING_STATUS_ROLE,
            assigneeId: task.claimHolderId,
            claimLeaseExpiresAt: expiredAt,
          },
          data: {
            statusRole: null,
            assigneeId: targetId,
            assigneeIds: escalatedAssigneeIds(targetId, decision.assigneeIds),
            ...noLease,
            attentionReason: 'agent_stalled',
            attentionAt: now,
          },
        })
        if (moved.count !== 1) return false
        await tx.comment.create({
          data: {
            taskId: task.id,
            authorId: null,
            content: escalationComment('agent_stalled', { expiries, lastHeartbeat: task.claimHeartbeatAt }),
          },
        })
        return true
      })
      if (escalated) {
        report.escalated += 1
        await recordEscalation({
          taskId: task.id,
          targetId,
          fromStatusRole: DOING_STATUS_ROLE,
          formerAssigneeId: task.claimHolderId,
          reason: 'agent_stalled',
        })
      }
      continue
    }
    const release = decision.kind === 'escalate'
      ? decideExpiredLease({ ...task, enrolled: task.lists.some(list => list.agentClaimRequired), awaitingHandoff: false })
      : decision
    if (release.kind !== 'release') continue

    const released = await prisma.$transaction(async tx => {
      const moved = await tx.task.updateMany({
        where: {
          id: task.id,
          completed: false,
          statusRole: DOING_STATUS_ROLE,
          assigneeId: task.claimHolderId,
          claimLeaseExpiresAt: expiredAt,
        },
        data: {
          statusRole: READY_STATUS_ROLE,
          assigneeId: release.assigneeId,
          assigneeIds: release.assigneeIds,
          ...noLease,
        },
      })
      if (moved.count !== 1) return false
      await tx.comment.create({
        data: { taskId: task.id, authorId: null, content: expiredLeaseComment(task.claimHeartbeatAt, expiredAt) },
      })
      return true
    })
    if (released) {
      report.released += 1
      // ADEV-1026: a returned task is runnable again; wake a run now rather than wait for a schedule
      // GitHub may drop. No actor: nobody wrote this, so no mailbox is spared the wake.
      await wakeAgentsForTaskWrite({
        before: { id: task.id, statusRole: DOING_STATUS_ROLE, completed: false, assigneeId: task.claimHolderId },
        after: { id: task.id, statusRole: READY_STATUS_ROLE, completed: false, assigneeId: release.assigneeId },
      })
    }
  }

  return report
}
