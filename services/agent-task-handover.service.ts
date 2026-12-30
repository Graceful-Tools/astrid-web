/**
 * The agent holding a task hands it to another agent on the same list (ADEV-1380): Jon's Claude
 * builds, Cathy's Copilot reviews.
 *
 * - WHO MAY HAND IT OVER is who may release it: `resolveClaimPrincipal` says which agent the caller
 *   is, and the claim service's own release writes the row, so a claim lost in the meantime wins.
 * - WHO MAY RECEIVE IT is the rule every assignment follows (services/assignee-authorization.ts,
 *   astrid-core's `mayGiveWork`), asked for the person the handing agent belongs to. So two agents
 *   of one person always may, and another person's only when its owner takes work from the list.
 * - AFTER `AGENT_HANDOVER_LIMIT` handovers with no person acting, the next one goes to a person: the
 *   board's escalation target, as every stuck task does (docs/specs/STUCK_TASK_ESCALATION.md).
 */
import { listVisibilityWhere } from '@/lib/list-permissions'
import { taskWriteAccessWhere, type AuthContext } from '@/lib/api-auth-middleware'
import { stopWorkingOnComment } from '@/lib/agent-comment-working'
import { AGENT_HANDOVER_LIMIT, agentHandoverComment, type AgentHandoverRequest } from '@/lib/agent-handover'
import type { AgentTaskClaimResult, AgentTaskClaimTask } from '@/lib/agent-task-claim'
import { wakeAgentsForTaskWrite } from '@/lib/agent-wake'
import { agentEmail } from '@/lib/brand/agent-emails'
import { agentLocalPart } from '@/lib/custom-agents/agents-of-kind'
import { PERSONAL_AGENT_SELECT, isPersonalAgent, personalAgentOwnerId } from '@/lib/custom-agents/personal-agent'
import { createLogger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { runtimePrincipalOf } from '@/lib/runtime-binding/task-runtime'
import { runtimeBindingDenialStatus } from '@/lib/runtime-binding/denial-response'
import { cancelActiveCodingWorkflow } from '@/lib/tasks/cancel-active-coding-workflow'
import { recordTaskEvents } from '@/lib/task-events'
import { TASK_FULL_INCLUDE } from '@/lib/task-query-utils'
import { DOING_STATUS_ROLE, READY_STATUS_ROLE } from '@/lib/task-status'
import { dispatchAgentAssignment } from '@/services/agent-assignment-dispatch'
import { claimAgentTask, resolveClaimPrincipal, type ClaimHandOver } from '@/services/agent-task-claim.service'
import { authorizeAssigneeWrite } from '@/services/assignee-authorization'
import { ATTENTION_TARGET_SELECT, attentionTargetFor, escalatedAssigneeIds, recordEscalation } from '@/services/task-attention.service'
import { broadcastServerTaskMove } from '@/services/task-move-broadcast'

const log = createLogger('services.agent-task-handover')

interface Named { id: string; name: string | null }

export type AgentHandoverResult =
  | {
      ok: true
      /** `needs_person`: agents had passed it on too often, so `to` is a person. */
      outcome: 'handed_over' | 'needs_person'
      from: Named
      to: Named
      task: AgentTaskClaimTask
    }
  | { ok: false; status: number; error: string; code?: string; reason?: unknown }

const refuse = (status: number, code: string, error: string) => ({ ok: false as const, status, code, error })

const notHolder = () =>
  refuse(409, 'HANDOFF_NOT_HOLDER', 'Only the agent holding this task in Doing can hand it over. Claim it first.')

/** An active agent by id, address or mailbox. */
function findAgent(ref: string) {
  const address = ref.toLowerCase()
  return prisma.user.findFirst({
    where: { isAIAgent: true, isActive: true, OR: [{ id: ref }, { email: address.includes('@') ? address : agentEmail(address) }] },
    select: PERSONAL_AGENT_SELECT,
  })
}

/** Handovers since a person last wrote on the task or changed it. */
async function handoversWithoutAPerson(taskId: string): Promise<number> {
  const newest = { orderBy: { createdAt: 'desc' }, select: { createdAt: true } } as const
  const [comment, change] = await Promise.all([
    prisma.comment.findFirst({ where: { taskId, author: { isAIAgent: false } }, ...newest }),
    prisma.taskEvent.findFirst({ where: { taskId, actorType: 'user' }, ...newest }),
  ])
  const since = Math.max(comment?.createdAt.getTime() ?? 0, change?.createdAt.getTime() ?? 0)
  return prisma.taskEvent.count({ where: { taskId, kind: 'agent_handoff', createdAt: { gt: new Date(since) } } })
}

export async function handOverTask(args: {
  taskId: string
  auth: AuthContext
  request: AgentHandoverRequest
  /** MCP names the agent handing over by id. As a mailbox it goes through the claim's rule on who may act as it. */
  aiAgentId?: string | null
}): Promise<AgentHandoverResult> {
  const { taskId, auth, request, aiAgentId } = args

  const named = !request.agentMailbox && aiAgentId
    ? await prisma.user.findUnique({ where: { id: aiAgentId }, select: { email: true } })
    : null
  const principal = await resolveClaimPrincipal(auth, taskId, named ? agentLocalPart(named) : request.agentMailbox)
  if (!principal) {
    return refuse(403, 'HANDOFF_AGENT_REQUIRED', 'Only an agent can hand its task over. Use the agent\'s own key, or name your agent with agentMailbox.')
  }
  const [holder, task] = await Promise.all([
    prisma.user.findUnique({ where: { id: principal.agentId }, select: PERSONAL_AGENT_SELECT }),
    prisma.task.findUnique({
      where: { id: taskId },
      select: {
        id: true, completed: true, statusRole: true, assigneeId: true, assigneeIds: true,
        ...ATTENTION_TARGET_SELECT,
        lists: { select: { id: true, ...ATTENTION_TARGET_SELECT.lists.select } },
      },
    }),
  ])
  if (!holder || !task) return refuse(404, 'NOT_FOUND', 'Task not found')
  // Before the next agent is looked up, so only the holder learns who is on the list. The release checks it again.
  if (task.completed || task.statusRole !== DOING_STATUS_ROLE || task.assigneeId !== holder.id) return notHolder()

  const listIds = task.lists.map(list => list.id)
  const target = await findAgent(request.toAgent)
  if (target?.id === holder.id) return refuse(400, 'HANDOFF_TO_SELF', 'This agent already holds the task')
  // A shared agent (claude@) sits on no list: whether it may be given work here is the rule below.
  const onList = !!target && (!isPersonalAgent(target) || (await prisma.taskList.count({
    where: { id: { in: listIds }, ...listVisibilityWhere(target.id, { includePublic: false, reachesTasks: true }) },
  })) > 0)
  if (!target || !onList) return refuse(404, 'AGENT_NOT_ON_LIST', 'No agent by that name is on this list')

  const others = task.assigneeIds.filter(id => id !== target.id)
  const allowed = await authorizeAssigneeWrite({
    intent: { assigneeId: target.id },
    // A person's agents act for that person here. The shared agents keep their own, stricter rule.
    actorId: (isPersonalAgent(target) ? personalAgentOwnerId(holder) : null) ?? auth.userId,
    task: { id: task.id, creatorId: task.creatorId, assigneeId: task.assigneeId, assigneeIds: others },
    targetListIds: listIds,
    requireListMembership: true,
  })
  if (!allowed.ok) return allowed
  // Allowed to give it, but the agent has to be able to open and claim it as well.
  if (isPersonalAgent(target) && !(await prisma.task.count({ where: { id: taskId, ...taskWriteAccessWhere(target.id) } }))) {
    return refuse(403, 'AGENT_CANNOT_EDIT_LIST', 'That agent cannot change tasks in this list')
  }

  const from: Named = { id: holder.id, name: holder.name }
  const stopped = (await handoversWithoutAPerson(taskId)) >= AGENT_HANDOVER_LIMIT
  const personId = stopped ? attentionTargetFor(task) : null
  const person = personId ? await prisma.user.findUnique({ where: { id: personId }, select: { id: true, name: true } }) : null
  if (stopped && !person) {
    return refuse(409, 'HANDOFF_LIMIT', 'Agents have passed this task on too many times. A person has to step in first.')
  }
  const content = agentHandoverComment({
    from: holder.name ?? holder.email, to: target.name ?? target.email, finished: request.finished, next: request.next, stopped,
  })
  const handOver: ClaimHandOver = {
    assigneeIds: person ? escalatedAssigneeIds(person.id, others.filter(id => id !== holder.id)) : allowed.assigneeIds,
    data: person
      ? { statusRole: null, attentionReason: 'agent_wake_capped', attentionAt: new Date() }
      : { statusRole: READY_STATUS_ROLE },
    record: async db => {
      await db.comment.create({ data: { taskId, authorId: holder.id, content, type: 'MARKDOWN' } })
      if (!person) {
        await db.taskEvent.create({ data: { taskId, actorId: holder.id, actorType: 'agent', kind: 'agent_handoff', from: holder.id, to: target.id } })
      }
    },
  }

  const released = await claimAgentTask({
    taskId,
    userId: auth.userId,
    agentId: principal.agentId,
    agentMailbox: principal.agentMailbox,
    agentEmail: principal.agentEmail,
    principal: runtimePrincipalOf(auth),
    action: 'release',
    workerId: request.workerId,
    handOver,
  })
  if (released.outcome !== 'released' || !released.task) return refusedRelease(released)

  const to: Named = person ?? { id: target.id, name: target.name }
  await announce({ taskId, from, to, toPerson: !!person })
  return { ok: true, outcome: person ? 'needs_person' : 'handed_over', from, to, task: released.task }
}

function refusedRelease(result: AgentTaskClaimResult): AgentHandoverResult {
  if (result.outcome === 'binding_denied' && result.binding) {
    return refuse(runtimeBindingDenialStatus(result.binding), 'BINDING_DENIED', result.binding.message)
  }
  if (result.outcome === 'not_found') return refuse(404, 'NOT_FOUND', 'Task not found')
  if (result.outcome === 'forbidden') return refuse(403, 'FORBIDDEN', 'Access denied to this task')
  return notHolder()
}

/** History, open boards, and whoever has it now. Best-effort: the task has already changed hands. */
async function announce(args: { taskId: string; from: Named; to: Named; toPerson: boolean }): Promise<void> {
  const { taskId, from, to, toPerson } = args
  try {
    await stopWorkingOnComment(taskId, from.id)
    await cancelActiveCodingWorkflow({ taskId, reason: 'Handed over to another agent' })
    if (toPerson) {
      return await recordEscalation({
        taskId, targetId: to.id, fromStatusRole: DOING_STATUS_ROLE, formerAssigneeId: from.id, reason: 'agent_wake_capped',
      })
    }
    await recordTaskEvents({
      taskId, actorId: from.id, actorType: 'agent',
      events: [
        { kind: 'status_changed', from: DOING_STATUS_ROLE, to: READY_STATUS_ROLE },
        { kind: 'assigned', from: from.id, to: to.id },
      ],
    })
    const task = await prisma.task.findUnique({ where: { id: taskId }, include: TASK_FULL_INCLUDE })
    if (task) await broadcastServerTaskMove(task, from.id)
    await dispatchAgentAssignment({ taskId, assigneeId: to.id, previousAssigneeId: from.id, deferred: true })
    await wakeAgentsForTaskWrite({
      before: { id: taskId, statusRole: DOING_STATUS_ROLE, assigneeId: from.id },
      after: { id: taskId, statusRole: READY_STATUS_ROLE, assigneeId: to.id },
      actor: { id: from.id, type: 'agent' },
    })
  } catch (err) {
    log.error({ err, taskId }, 'Failed to announce a task one agent handed to another')
  }
}
