import { assigneeIdsOf } from '@/lib/task-assignees'
import {
  DOING_STATUS_ROLE,
  READY_STATUS_ROLE,
} from '@/lib/task-status'
import { taskWriteAccessWhere, type AuthContext } from '@/lib/api-auth-middleware'
import { agentLocalPart, personalClaimant } from '@/lib/custom-agents/agents-of-kind'
import { isPersonalAgent, personalAgentOwnerId } from '@/lib/custom-agents/personal-agent'
import {
  claimLeaseExpiry,
  claimsOnBehalfOfAgent,
  claimWorkerAllows,
  resolveAgentTaskClaimPrincipal,
  type AgentTaskClaimAction,
  type AgentTaskClaimPrincipal,
  type AgentTaskClaimResult,
  type AgentTaskClaimTask,
} from '@/lib/agent-task-claim'
import { prisma } from '@/lib/prisma'
import { CLAIM_ORIGIN_CLEARED } from '@/lib/tasks/v1-task-working'
import { agentEmail, agentMailboxFromEmail, isBrandAgentEmail } from '@/lib/brand/agent-emails'
import { routingRefusal } from '@/services/orchestration-policy.service'
import { authorizeAssigneeChange } from '@/services/assignee-authorization'
import type { Prisma } from '@prisma/client'
import type { RuntimeBindingDenial } from '@/lib/ai/runtime-binding-resolver'
import { gateBoundClaim, runFencedClaim } from '@/lib/runtime-binding/claim-fence'

const CLAIM_TASK_SELECT = {
  id: true,
  statusRole: true,
  completed: true,
  assigneeId: true,
  assigneeIds: true,
  updatedAt: true,
  claimLeaseExpiresAt: true,
  claimHolderId: true,
  claimWorkerId: true,
} as const

/** The row as read: the snapshot plus whose lease it is, which stays server-side. */
type ClaimRow = AgentTaskClaimTask & { claimHolderId?: string | null }

function snapshot(task: ClaimRow): AgentTaskClaimTask {
  return {
    id: task.id,
    statusRole: task.statusRole,
    completed: task.completed,
    assigneeId: task.assigneeId,
    assigneeIds: [...task.assigneeIds],
    updatedAt: task.updatedAt,
    claimLeaseExpiresAt: task.claimLeaseExpiresAt ?? null,
    claimWorkerId: task.claimWorkerId ?? null,
  }
}

async function findAccessibleTask(
  taskId: string,
  userId: string,
): Promise<{ task: ClaimRow } | { outcome: 'not_found' | 'forbidden' }> {
  const task = await prisma.task.findFirst({
    where: { id: taskId, ...taskWriteAccessWhere(userId) },
    select: CLAIM_TASK_SELECT,
  })
  if (task) return { task }

  const exists = await prisma.task.findUnique({
    where: { id: taskId },
    select: { id: true },
  })
  return exists ? { outcome: 'forbidden' } : { outcome: 'not_found' }
}

async function currentAccessibleTask(
  taskId: string,
  userId: string,
): Promise<AgentTaskClaimResult> {
  const found = await findAccessibleTask(taskId, userId)
  return 'task' in found
    ? { outcome: 'conflict', task: snapshot(found.task) }
    : { outcome: found.outcome, task: null }
}

function bindingDenied(denial: RuntimeBindingDenial): AgentTaskClaimResult {
  const { reason, bindingId, boardId, message } = denial
  return { outcome: 'binding_denied', task: null, binding: { reason, bindingId, boardId, message } }
}

/** Where a released task goes when it is handed on rather than given back (ADEV-1380). */
export interface ClaimHandOver {
  /** The assignees after the release, the next holder first. */
  assigneeIds: string[]
  /** What else the row takes: its column, and why a person is being asked. */
  data: Pick<Prisma.TaskUncheckedUpdateManyInput, 'statusRole' | 'attentionReason' | 'attentionAt'>
  /** Written with the release or not at all. */
  record: (db: Prisma.TransactionClient) => Promise<unknown>
}

export async function claimAgentTask(input: {
  taskId: string
  userId: string
  agentId: string
  /** The agent's mailbox, for the orchestration policy (ADEV-36). Read from `agentEmail` when absent. */
  agentMailbox?: string | null
  action: AgentTaskClaimAction
  /** The agent's address, for the runtime-binding gate (AWTD-1669). */
  agentEmail?: string | null
  /** The caller's OAuth client id; null for any other authentication. */
  principal?: string | null
  /** Lease length for claim and heartbeat (AWTD-1688). */
  leaseSeconds?: number
  /** The worker on the mailbox making the request (ADEV-448). */
  workerId?: string | null
  /** Only with `release`. */
  handOver?: ClaimHandOver
  now?: Date
}): Promise<AgentTaskClaimResult> {
  const { taskId, userId, agentId, action, handOver } = input
  const now = input.now ?? new Date()
  const lease = {
    claimLeaseExpiresAt: claimLeaseExpiry(now, input.leaseSeconds),
    claimHeartbeatAt: now,
    claimHolderId: agentId,
  }
  const workerId = input.workerId ?? null
  const noLease = { claimLeaseExpiresAt: null, claimHeartbeatAt: null, claimHolderId: null, claimWorkerId: null, ...CLAIM_ORIGIN_CLEARED }
  // Enforced in the conditional updates too, so a race cannot slip past the pre-read.
  const workerWhere = { OR: [{ claimWorkerId: null }, { claimWorkerId: workerId }] }
  const found = await findAccessibleTask(taskId, userId)
  if (!('task' in found)) return { outcome: found.outcome, task: null }

  const task = found.task
  if (task.completed) return { outcome: 'not_ready', task: snapshot(task) }

  // The runtime-binding pilot (AWTD-1669). Off, or on an unbound task, this is
  // `legacy` with no query and the writes below run exactly as before. On a
  // bound task only the binding's runtime may act, and a claim is fenced.
  const gateInput = {
    taskId,
    agentEmail: input.agentEmail ?? null,
    principal: input.principal ?? null,
  }
  const operation = `claim:${action}`
  const binding = await gateBoundClaim(gateInput, { actorUserId: userId, operation })
  if (binding.kind === 'denied') return bindingDenied(binding.denial)
  const legacyClient = prisma as unknown as Prisma.TransactionClient
  type ClaimRows = ClaimRow[]
  const runWrite = async (
    write: (db: Prisma.TransactionClient) => Promise<ClaimRows>,
    takesCapacity: boolean,
  ): Promise<ClaimRows | AgentTaskClaimResult> => {
    if (binding.kind !== 'bound') return handOver ? prisma.$transaction(write) : write(legacyClient)
    const outcome = await runFencedClaim({
      plan: binding.plan,
      gate: gateInput,
      actorUserId: userId,
      operation,
      takesCapacity,
      write,
      started: rows => takesCapacity && rows.length === 1,
    })
    if (outcome.kind === 'denied') return bindingDenied(outcome.denial)
    return outcome.kind === 'stale' ? [] : outcome.value
  }

  if (action === 'resume') {
    return task.statusRole === DOING_STATUS_ROLE && task.assigneeId === agentId &&
      claimWorkerAllows(task.claimWorkerId, workerId)
      ? { outcome: 'already_yours', task: snapshot(task) }
      : task.statusRole === DOING_STATUS_ROLE
        ? { outcome: 'conflict', task: snapshot(task) }
        : { outcome: 'not_ready', task: snapshot(task) }
  }

  if (action === 'heartbeat') {
    // Only the holder renews, and only while it still has the task in Doing. A
    // lease someone else holds is theirs; a task that left Doing (or was
    // released when its lease ran out) answers not_ready, the cue to stop.
    if (task.statusRole !== DOING_STATUS_ROLE) return { outcome: 'not_ready', task: snapshot(task) }
    if (task.assigneeId !== agentId || (task.claimHolderId && task.claimHolderId !== agentId) ||
        !claimWorkerAllows(task.claimWorkerId, workerId)) {
      return { outcome: 'conflict', task: snapshot(task) }
    }
    // updatedAt is written back unchanged: a heartbeat is not an edit, so it
    // must not reorder "recently updated" or invalidate a client's version.
    const renewed = await runWrite(db => db.task.updateManyAndReturn({
      where: {
        id: taskId,
        completed: false,
        statusRole: DOING_STATUS_ROLE,
        assigneeId: agentId,
        AND: [
          taskWriteAccessWhere(userId),
          { OR: [{ claimHolderId: null }, { claimHolderId: agentId }] },
          workerWhere,
        ],
      },
      // The worker id belongs to the claim: a heartbeat renews the lease and never rewrites it.
      data: {
        claimLeaseExpiresAt: lease.claimLeaseExpiresAt,
        claimHeartbeatAt: lease.claimHeartbeatAt,
        claimHolderId: agentId,
        updatedAt: task.updatedAt,
      },
      select: CLAIM_TASK_SELECT,
    }), false)
    if (!Array.isArray(renewed)) return renewed
    if (renewed.length === 1) return { outcome: 'renewed', task: snapshot(renewed[0]) }
    const current = await currentAccessibleTask(taskId, userId)
    if (current.outcome === 'conflict' && current.task &&
        (current.task.completed || current.task.statusRole !== DOING_STATUS_ROLE)) {
      return { outcome: 'not_ready', task: current.task }
    }
    return current
  }

  if (action === 'claim') {
    if (task.statusRole === DOING_STATUS_ROLE && task.assigneeId === agentId) {
      if (!claimWorkerAllows(task.claimWorkerId, workerId)) return { outcome: 'conflict', task: snapshot(task) }
      return { outcome: 'already_yours', task: snapshot(task) }
    }
    // Another agent already holds it: the same answer whether this caller lost the
    // race or read the task just after the winner committed.
    if (task.statusRole === DOING_STATUS_ROLE && task.assigneeId) {
      return { outcome: 'conflict', task: snapshot(task) }
    }
    if (task.statusRole !== READY_STATUS_ROLE) {
      return { outcome: 'not_ready', task: snapshot(task) }
    }
    if (task.assigneeId && task.assigneeId !== agentId) {
      return { outcome: 'conflict', task: snapshot(task) }
    }

    // Taking a task nobody assigned is the routing question (ADEV-36). A task already
    // assigned to this agent was routed by whoever assigned it.
    if (!task.assigneeId) {
      const mailbox = input.agentMailbox ?? agentMailboxFromEmail(input.agentEmail)
      const refusal = mailbox ? await routingRefusal(taskId, mailbox) : null
      if (refusal) return { outcome: 'forbidden', task: null, policy: refusal }
    }

    const assigneeIds = [agentId, ...assigneeIdsOf(task).filter(id => id !== agentId)]
    const claimed = await runWrite(db => db.task.updateManyAndReturn({
      where: {
        id: taskId,
        completed: false,
        statusRole: READY_STATUS_ROLE,
        assigneeIds: { equals: task.assigneeIds },
        AND: [
          taskWriteAccessWhere(userId),
          { OR: [{ assigneeId: null }, { assigneeId: agentId }] },
        ],
      },
      data: {
        assigneeId: agentId,
        assigneeIds,
        statusRole: DOING_STATUS_ROLE,
        ...lease,
        claimWorkerId: workerId,
      },
      select: CLAIM_TASK_SELECT,
    }), true)
    if (!Array.isArray(claimed)) return claimed
    if (claimed.length === 1) {
      return { outcome: 'claimed', task: snapshot(claimed[0]) }
    }

    const current = await currentAccessibleTask(taskId, userId)
    if (current.outcome === 'conflict' && current.task) {
      if (current.task.completed) {
        return { outcome: 'not_ready', task: current.task }
      }
      if (current.task.statusRole === DOING_STATUS_ROLE) {
        return { outcome: 'conflict', task: current.task }
      }
      if (current.task.statusRole !== READY_STATUS_ROLE) {
        return { outcome: 'not_ready', task: current.task }
      }
    }
    return current
  }

  if (task.statusRole !== DOING_STATUS_ROLE) {
    return { outcome: 'not_ready', task: snapshot(task) }
  }
  if (task.assigneeId !== agentId || !claimWorkerAllows(task.claimWorkerId, workerId)) {
    return { outcome: 'conflict', task: snapshot(task) }
  }

  const assigneeIds = handOver?.assigneeIds ?? assigneeIdsOf(task).filter(id => id !== agentId)
  // A release ends a run: it frees capacity and never needs it.
  const released = await runWrite(async db => {
    const rows = await db.task.updateManyAndReturn({
      where: {
        id: taskId,
        completed: false,
        statusRole: DOING_STATUS_ROLE,
        assigneeId: agentId,
        assigneeIds: { equals: task.assigneeIds },
        AND: [taskWriteAccessWhere(userId), workerWhere],
      },
      data: {
        assigneeId: assigneeIds[0] ?? null,
        assigneeIds,
        statusRole: READY_STATUS_ROLE,
        ...noLease,
        ...handOver?.data,
      },
      select: CLAIM_TASK_SELECT,
    })
    if (rows.length === 1) await handOver?.record(db)
    return rows
  }, false)
  if (!Array.isArray(released)) return released
  if (released.length === 1) {
    return { outcome: 'released', task: snapshot(released[0]) }
  }

  const current = await currentAccessibleTask(taskId, userId)
  if (
    current.outcome === 'conflict' &&
    current.task &&
    (current.task.completed || current.task.statusRole !== DOING_STATUS_ROLE)
  ) {
    return { outcome: 'not_ready', task: current.task }
  }
  return current
}

/**
 * Which agent this request claims as. An agent's own credential acts as that agent, by its address
 * or, for a personal agent, by its kind (ADEV-1378). A person's names the agent: `claude` is their
 * own Claude when the task is that agent's, else the shared one.
 */
export async function resolveClaimPrincipal(auth: AuthContext, taskId: string, mailbox?: string): Promise<AgentTaskClaimPrincipal | null> {
  const bound = resolveAgentTaskClaimPrincipal(auth, mailbox)
  if (bound || !mailbox) return bound
  const delegated = claimsOnBehalfOfAgent(auth)
  const own = await personalClaimant({ userId: auth.agentUser?.id ?? auth.userId, mailbox, taskId })
  if (own && (delegated || own.id === (auth.agentUser?.id ?? auth.userId))) {
    return { agentId: own.id, agentEmail: own.email, agentMailbox: agentLocalPart(own) }
  }
  return delegated ? resolveDelegatedClaimPrincipal({ taskId, actorId: auth.userId, agentMailbox: mailbox }) : null
}

/**
 * The agent a person's credential claims for (AWTD-1688): a client-credentials
 * token, or any other token with no agent binding, names the agent with
 * `agentMailbox`. The named account must be an active agent of this brand, and
 * the caller must be allowed to put that agent on the task — the same rule as
 * assigning it (services/assignee-authorization.ts), so naming an agent here
 * grants nothing a task update would refuse. Null refuses (403).
 */
export async function resolveDelegatedClaimPrincipal(input: {
  taskId: string
  actorId: string
  agentMailbox: string
}): Promise<AgentTaskClaimPrincipal | null> {
  const email = agentEmail(input.agentMailbox.toLowerCase())
  if (!isBrandAgentEmail(email)) return null
  const agent = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, isAIAgent: true, isActive: true, aiAgentType: true, aiAgentConfig: true, agentOwnerId: true },
  })
  if (!agent?.isAIAgent || !agent.isActive || agent.email.toLowerCase() !== email) return null
  // Giving a personal agent work is not running it: only its owner claims as it (ADEV-1378).
  if (isPersonalAgent(agent) && personalAgentOwnerId(agent) !== input.actorId) return null

  const task = await prisma.task.findUnique({
    where: { id: input.taskId },
    select: { id: true, creatorId: true, lists: { select: { id: true } } },
  })
  // A missing task is the claim's own not_found, answered after this.
  if (!task) return { agentId: agent.id, agentEmail: agent.email, agentMailbox: input.agentMailbox }

  const allowed = await authorizeAssigneeChange({
    assigneeId: agent.id,
    actorId: input.actorId,
    task: { id: task.id, creatorId: task.creatorId },
    targetListIds: task.lists.map(list => list.id),
    requireListMembership: false,
  })
  return allowed.ok
    ? { agentId: agent.id, agentEmail: agent.email, agentMailbox: input.agentMailbox }
    : null
}
