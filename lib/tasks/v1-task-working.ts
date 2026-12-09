/**
 * `working` on the v1 task (ADEV-733): who is working an open Doing task, from where, since when,
 * and whether it is still alive. Built from the claim origin stored at claim time
 * (services/agent-claim-origin.service.ts), never by parsing the pickup comment.
 *
 * Absent, not null, when nobody is working the task, so a task that is not claimed reads exactly
 * as it did before. The raw `claim*` origin columns never go out beside it.
 */
import { DOING_STATUS_ROLE } from '@/lib/task-status'
import { agentClaimLiveness, type AgentClaimLivenessTask } from '@/lib/agent-claim-liveness'

export interface TaskClaimOriginRow {
  claimDevice?: string | null
  claimSession?: string | null
  claimSessionUrl?: string | null
  claimCommentId?: string | null
  claimStartedAt?: Date | string | null
}

/** What a released, lapsed or escalated claim leaves behind: nothing. */
export const CLAIM_ORIGIN_CLEARED = {
  claimDevice: null,
  claimSession: null,
  claimSessionUrl: null,
  claimCommentId: null,
  claimStartedAt: null,
} as const

export interface V1TaskWorking {
  agentName: string | null
  device: string | null
  session: string | null
  sessionUrl: string | null
  since: string
  live: boolean
  heartbeatAt: string | null
  /** The pickup comment, so a client can link the card to it. */
  commentId: string | null
}

export type WorkingRow =AgentClaimLivenessTask & TaskClaimOriginRow & { assignee?: { name?: string | null; isAIAgent?: boolean | null } | null }

const iso = (value: Date | string | null | undefined) => (value ? new Date(value).toISOString() : null)

export function v1TaskWorkingPatch(task: WorkingRow, now: Date = new Date()): { working?: V1TaskWorking } {
  const since = iso(task.claimStartedAt)
  if (!since) return {}
  // Same gate as the liveness question: open, in Doing, an agent's task. The lease may be absent
  // (a claim taken before leases existed), which is "not live" here, never a reason to hide it.
  if (task.completed || task.statusRole !== DOING_STATUS_ROLE || !task.assignee?.isAIAgent) return {}
  return {
    working: {
      agentName: task.assignee.name ?? null,
      device: task.claimDevice ?? null,
      session: task.claimSession ?? null,
      sessionUrl: task.claimSessionUrl ?? null,
      since,
      live: agentClaimLiveness(task, now) === 'live',
      heartbeatAt: iso(task.claimHeartbeatAt),
      commentId: task.claimCommentId ?? null,
    },
  }
}

/** The row without the stored claim origin, which `working` replaces. */
export function withoutClaimOrigin<T extends TaskClaimOriginRow>(task: T) {
  const { claimDevice, claimSession, claimSessionUrl, claimCommentId, claimStartedAt, ...rest } = task
  void claimDevice
  void claimSession
  void claimSessionUrl
  void claimCommentId
  void claimStartedAt
  return rest
}
