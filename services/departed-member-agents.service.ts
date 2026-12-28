/**
 * A person's own agent leaves a list with them (ADEV-1374).
 *
 * A Custom Agent is an account with its own key, held by the person who registered it. Its seat on
 * a list was a row of its own, so taking the person off left the agent reading the list and being
 * offered its work. Every path that ends a person's access calls `detachDepartedAgents` INSIDE the
 * transaction that ends it, so access never ends for one and not the other, and
 * `announceDetachedAgents` once that has committed.
 *
 * It only ever looks at the agents of the people who are leaving. Agents left behind before this
 * existed are counted by `findLeftBehindAgents` (lib/custom-agents/agent-list-seats.ts) and removed
 * by nobody until a person says so.
 */
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { wakeAgentsForTaskWrite } from '@/lib/agent-wake'
import { TESTING_STATUS_ROLE } from '@/lib/board-presets'
import { mapWithConcurrency } from '@/lib/concurrency'
import {
  AGENT_SEAT_SELECT,
  agentOwnerId,
  agentOwnerStillOnList,
  CUSTOM_AGENT_WHERE,
  SEAT_LIST_SELECT,
  type SeatList,
} from '@/lib/custom-agents/agent-list-seats'
import { listVisibilityWhere } from '@/lib/list-permissions'
import { createLogger } from '@/lib/logger'
import { assigneeIdsOf } from '@/lib/task-assignees'
import { diffTaskEvents, recordTaskEvents } from '@/lib/task-events'
import { TASK_FULL_INCLUDE } from '@/lib/task-query-utils'
import { READY_STATUS_ROLE, WAITING_STATUS_ROLE } from '@/lib/task-status'
import { CLAIM_ORIGIN_CLEARED } from '@/lib/tasks/v1-task-working'
import { announceListMemberRemoved, type MemberActor } from '@/services/list-member.service'
import { broadcastServerTaskMove } from '@/services/task-move-broadcast'

const log = createLogger('services.departed-member-agents')

/** Room for an agent holding many tasks; Prisma's default is five seconds. */
export const DETACH_TRANSACTION = { timeout: 30_000 } as const

const ANNOUNCE_CONCURRENCY = 5

type DetachClient = Pick<Prisma.TransactionClient, 'user' | 'listMember' | 'taskList' | 'task' | 'comment'>

interface SeatedAgent {
  id: string
  name: string | null
  email: string
}

interface TaskState {
  id: string
  statusRole: string | null
  completed: boolean
  assigneeId: string | null
}

export interface DetachedAgents {
  /** One per agent and list, with the roster as it was before the agent went. */
  seats: Array<{ agent: SeatedAgent; list: SeatList }>
  tasks: Array<{ before: TaskState; after: TaskState }>
}

export const NO_DETACHED_AGENTS: DetachedAgents = { seats: [], tasks: [] }

/**
 * Take the agents of `personIds` off the lists those people can no longer open. Call it after the
 * write that ended their access, in the same transaction. `listIds` narrows it to the lists
 * concerned; without it, every list the agents are on is checked.
 */
export async function detachDepartedAgents(
  tx: DetachClient,
  { personIds, listIds }: { personIds: string[]; listIds?: string[] },
): Promise<DetachedAgents> {
  if (personIds.length === 0 || listIds?.length === 0) return NO_DETACHED_AGENTS
  const onLists = listIds ? { listId: { in: listIds } } : {}

  // The owner is recorded in the config text, so SQL narrows and the parsed value decides.
  const candidates = await tx.user.findMany({
    where: {
      ...CUSTOM_AGENT_WHERE,
      listMemberships: { some: onLists },
      OR: personIds.map(id => ({ aiAgentConfig: { contains: id } })),
    },
    select: AGENT_SEAT_SELECT,
  })
  const people = new Set(personIds)
  const owned = new Map<string, { agent: SeatedAgent; ownerId: string }>()
  for (const { aiAgentConfig, ...agent } of candidates) {
    const ownerId = agentOwnerId({ aiAgentConfig })
    if (ownerId && people.has(ownerId)) owned.set(agent.id, { agent, ownerId })
  }
  if (owned.size === 0) return NO_DETACHED_AGENTS

  const held = await tx.listMember.findMany({
    where: { userId: { in: [...owned.keys()] }, ...onLists },
    select: { userId: true, list: { select: SEAT_LIST_SELECT } },
  })
  const seats = held.flatMap(({ userId, list }) => {
    const { agent, ownerId } = owned.get(userId)!
    return agentOwnerStillOnList(ownerId, list) ? [] : [{ agent, list }]
  })

  const leaving = new Map<string, { agent: SeatedAgent; listIds: string[] }>()
  for (const { agent, list } of seats) {
    await tx.listMember.deleteMany({ where: { listId: list.id, userId: agent.id } })
    // Or the list would go on handing it every new task.
    await tx.taskList.updateMany({ where: { id: list.id, defaultAssigneeId: agent.id }, data: { defaultAssigneeId: null } })
    const left = leaving.get(agent.id) ?? { agent, listIds: [] }
    left.listIds.push(list.id)
    leaving.set(agent.id, left)
  }

  const tasks: DetachedAgents['tasks'] = []
  for (const left of leaving.values()) tasks.push(...(await releaseAgentTasks(tx, left.agent, left.listIds)))
  return { seats, tasks }
}

/** Waiting carries its own wake condition, and Testing is work already landed: both keep their column. */
const laneAfterRelease = (statusRole: string | null) =>
  statusRole === WAITING_STATUS_ROLE || statusRole === TESTING_STATUS_ROLE ? statusRole : READY_STATUS_ROLE

function releaseComment(agent: SeatedAgent, after: TaskState): string {
  const lane = after.statusRole === READY_STATUS_ROLE ? 'The task is back in Ready' : 'The task keeps its column'
  return `🔁 ${agent.name || agent.email} is no longer on this list, because the person it belongs to no longer has access. ${lane}${after.assigneeId ? '' : ', unassigned'}.`
}

async function releaseAgentTasks(
  tx: DetachClient,
  agent: SeatedAgent,
  listIds: string[],
): Promise<DetachedAgents['tasks']> {
  // A task the agent can still open through another list is still its to do.
  const unreachable = {
    completed: false,
    lists: {
      some: { id: { in: listIds } },
      none: listVisibilityWhere(agent.id, { includePublic: false, includeDerivedLabels: false }),
    },
  } satisfies Prisma.TaskWhereInput

  await tx.task.updateMany({
    where: { ...unreachable, handoffReturnAssigneeId: agent.id },
    data: { handoffReturnAssigneeId: null },
  })

  const held = await tx.task.findMany({
    where: { ...unreachable, OR: [{ assigneeId: agent.id }, { assigneeIds: { has: agent.id } }] },
    select: { id: true, statusRole: true, completed: true, assigneeId: true, assigneeIds: true },
  })

  const released: DetachedAgents['tasks'] = []
  for (const { assigneeIds: everyone, ...before } of held) {
    const assigneeIds = assigneeIdsOf({ assigneeId: before.assigneeId, assigneeIds: everyone }).filter(id => id !== agent.id)
    // Helping on somebody else's task: it stays where it is, with them.
    const led = before.assigneeId === agent.id
    const after: TaskState = {
      ...before,
      assigneeId: assigneeIds[0] ?? null,
      statusRole: led ? laneAfterRelease(before.statusRole) : before.statusRole,
    }
    const written = await tx.task.updateMany({
      where: { id: before.id, completed: false, assigneeId: before.assigneeId },
      data: {
        assigneeId: after.assigneeId,
        assigneeIds,
        statusRole: after.statusRole,
        ...(led
          ? { claimLeaseExpiresAt: null, claimHeartbeatAt: null, claimHolderId: null, claimWorkerId: null, ...CLAIM_ORIGIN_CLEARED }
          : {}),
      },
    })
    if (written.count === 0) continue
    if (led) await tx.comment.create({ data: { taskId: before.id, authorId: null, content: releaseComment(agent, after) } })
    released.push({ before, after })
  }
  return released
}

/**
 * What follows the commit: caches, the list_member_removed event, the task history, the moved cards
 * and a wake for whoever can take the work. Best-effort, because the access has already ended.
 */
export async function announceDetachedAgents(detached: DetachedAgents, actor: MemberActor): Promise<void> {
  for (const { agent, list } of detached.seats) {
    try {
      await announceListMemberRemoved({ list, member: agent, actor })
    } catch (err) {
      log.error({ err, listId: list.id, agentId: agent.id }, 'Failed to announce an agent leaving with its owner')
    }
  }
  await mapWithConcurrency(detached.tasks, ANNOUNCE_CONCURRENCY, async ({ before, after }) => {
    try {
      await recordTaskEvents({ taskId: before.id, actorId: null, actorType: 'system', events: diffTaskEvents(before, after) })
      const task = await prisma.task.findUnique({ where: { id: before.id }, include: TASK_FULL_INCLUDE })
      if (task) await broadcastServerTaskMove(task, before.assigneeId)
      await wakeAgentsForTaskWrite({ before, after })
    } catch (err) {
      log.error({ err, taskId: before.id }, 'Failed to announce a task its departed agent was holding')
    }
  })
}

/**
 * Delete a person's account, and with it every list seat and project role their agents hold. The
 * agents' own accounts stay: deleting one deletes the lists it owns.
 */
export async function deleteUserAndDetachAgents(userId: string): Promise<void> {
  const detached = await prisma.$transaction(async tx => {
    await tx.user.delete({ where: { id: userId } })
    const agents = await tx.user.findMany({
      where: { ...CUSTOM_AGENT_WHERE, aiAgentConfig: { contains: userId } },
      select: AGENT_SEAT_SELECT,
    })
    const agentIds = agents.filter(agent => agentOwnerId(agent) === userId).map(agent => agent.id)
    if (agentIds.length > 0) {
      // Before the seats: a project role reaches the project's lists, and so the tasks on them.
      await tx.projectMember.deleteMany({
        where: { userId: { in: agentIds }, project: { ownerId: { notIn: agentIds } } },
      })
    }
    return detachDepartedAgents(tx, { personIds: [userId] })
  }, DETACH_TRANSACTION)
  await announceDetachedAgents(detached, { id: userId })
}
