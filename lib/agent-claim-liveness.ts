import { DOING_STATUS_ROLE } from '@/lib/task-status'

/**
 * Is the agent on a Doing card alive? (ADEV-506)
 *
 * `live` while its claim heartbeat holds the lease, `lapsed` once the lease has run
 * out, and null when the question does not apply: not in Doing, not an agent's task,
 * or no lease on the wire (a claim taken before leases existed never lapses).
 */
export type AgentClaimLiveness = 'live' | 'lapsed'

export interface AgentClaimLivenessTask {
  statusRole?: string | null
  completed?: boolean
  assignee?: { isAIAgent?: boolean | null } | null
  claimHeartbeatAt?: Date | string | null
  claimLeaseExpiresAt?: Date | string | null
}

export function agentClaimLiveness(
  task: AgentClaimLivenessTask,
  now: Date = new Date(),
): AgentClaimLiveness | null {
  if (task.completed || task.statusRole !== DOING_STATUS_ROLE) return null
  if (!task.assignee?.isAIAgent) return null
  if (!task.claimLeaseExpiresAt || !task.claimHeartbeatAt) return null
  const expires = new Date(task.claimLeaseExpiresAt).getTime()
  if (Number.isNaN(expires)) return null
  return expires > now.getTime() ? 'live' : 'lapsed'
}
