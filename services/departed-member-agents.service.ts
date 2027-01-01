/**
 * A person's own agent leaves a list with them (ADEV-1374).
 *
 * A Custom Agent is an account with its own key, held by the person who registered it. Its seat on
 * a list was a row of its own, so taking the person off left the agent reading the list and being
 * offered its work. Every path that ends a person's access calls `detachDepartedAgents` INSIDE the
 * transaction that ends it, so access never ends for one and not the other, and
 * `announceDetachedAgents` (services/departed-member-agents-announce.ts) once that has committed.
 *
 * The same call stops the list naming them as its default assignee (ADEV-1629), because every way of
 * leaving already comes through here.
 *
 * It only ever looks at the agents of the people who are leaving. Agents left behind before this
 * existed are counted by `findLeftBehindAgents` (lib/custom-agents/agent-list-seats.ts) and removed
 * by nobody until a person says so.
 */
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { TESTING_STATUS_ROLE } from '@/lib/board-presets'
import {
  AGENT_SEAT_SELECT,
  agentOwnerStillOnList,
  agentsOwnedByWhere,
  SEAT_LIST_SELECT,
  type SeatList,
} from '@/lib/custom-agents/agent-list-seats'
import { personalAgentOwnerId } from '@/lib/custom-agents/personal-agent'
import { UNASSIGNED } from '@/lib/default-assignee'
import { onListWhere } from '@/lib/list-people'
import { getUserRoleInProject, listVisibilityWhere } from '@/lib/list-permissions'
import { assigneeIdsOf } from '@/lib/task-assignees'
import { READY_STATUS_ROLE, WAITING_STATUS_ROLE } from '@/lib/task-status'
import { CLAIM_ORIGIN_CLEARED } from '@/lib/tasks/v1-task-working'

/** Room for an agent holding many tasks; Prisma's default is five seconds. */
export const DETACH_TRANSACTION = { timeout: 30_000 } as const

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

/** Somebody still on the list, by a seat or through its project, can still be given its tasks, so they stay. */
async function resetDepartedDefaults(tx: DetachClient, personIds: string[], listIds?: string[]): Promise<void> {
  await tx.taskList.updateMany({
    where: {
      ...(listIds ? { id: { in: listIds } } : {}),
      OR: personIds.map(id => ({ defaultAssigneeId: id, NOT: onListWhere(id) })),
    },
    data: { defaultAssigneeId: UNASSIGNED },
  })
}

/**
 * Take the agents of `personIds` off the lists those people can no longer open, and reset the
 * default assignee where it was one of those people. Call it after the write that ended their
 * access, in the same transaction. `listIds` narrows it to the lists concerned; without it, every
 * list is checked.
 *
 * `leftProject` says access through a project has ended for these accounts. The agents among them had
 * the lists through it, with no seat to take away (ADEV-1683), so their work there is given back too.
 * Ending a seat does not pass it: taking an agent off one list leaves its tasks as they are.
 */
export async function detachDepartedAgents(
  tx: DetachClient,
  { personIds, listIds, leftProject = [] }: { personIds: string[]; listIds?: string[]; leftProject?: string[] },
): Promise<DetachedAgents> {
  if (personIds.length === 0 || listIds?.length === 0) return NO_DETACHED_AGENTS
  await resetDepartedDefaults(tx, personIds, listIds)
  const seats = await endAgentSeats(tx, personIds, listIds)

  const leaving = new Map<string, LeavingAgent>()
  for (const { agent, list } of seats) {
    const left = leaving.get(agent.id) ?? { agent, listIds: [], withOwner: true }
    left.listIds.push(list.id)
    leaving.set(agent.id, left)
  }
  if (listIds && leftProject.length > 0) {
    const agents = await tx.user.findMany({
      where: { id: { in: leftProject }, isAIAgent: true }, select: { id: true, name: true, email: true },
    })
    for (const agent of agents) leaving.set(agent.id, { agent, listIds, withOwner: leaving.has(agent.id) })
  }

  const tasks: DetachedAgents['tasks'] = []
  for (const left of leaving.values()) tasks.push(...(await releaseAgentTasks(tx, left)))
  return { seats, tasks }
}

interface LeavingAgent {
  agent: SeatedAgent
  listIds: string[]
  /** Its seat ended because its owner's access did. */
  withOwner: boolean
}

/** End the seats of these people's agents on the lists the people can no longer open. */
async function endAgentSeats(tx: DetachClient, personIds: string[], listIds?: string[]): Promise<DetachedAgents['seats']> {
  const onLists = listIds ? { listId: { in: listIds } } : {}

  // SQL narrows and the parsed owner decides.
  const candidates = await tx.user.findMany({
    where: { ...agentsOwnedByWhere(personIds), listMemberships: { some: onLists } },
    select: AGENT_SEAT_SELECT,
  })
  const people = new Set(personIds)
  const owned = new Map<string, { agent: SeatedAgent; ownerId: string }>()
  for (const candidate of candidates) {
    const ownerId = personalAgentOwnerId(candidate)
    const { id, name, email } = candidate
    if (ownerId && people.has(ownerId)) owned.set(id, { agent: { id, name, email }, ownerId })
  }
  if (owned.size === 0) return []

  const held = await tx.listMember.findMany({
    where: { userId: { in: [...owned.keys()] }, ...onLists },
    select: { userId: true, list: { select: SEAT_LIST_SELECT } },
  })
  const seats = held.flatMap(({ userId, list }) => {
    const { agent, ownerId } = owned.get(userId)!
    return agentOwnerStillOnList(ownerId, list) ? [] : [{ agent, list }]
  })

  for (const { agent, list } of seats) {
    await tx.listMember.deleteMany({ where: { listId: list.id, userId: agent.id } })
    // Or the list would go on handing it every new task.
    await tx.taskList.updateMany({ where: { id: list.id, defaultAssigneeId: agent.id }, data: { defaultAssigneeId: null } })
  }
  return seats
}

/** Waiting carries its own wake condition, and Testing is work already landed: both keep their column. */
const laneAfterRelease = (statusRole: string | null) =>
  statusRole === WAITING_STATUS_ROLE || statusRole === TESTING_STATUS_ROLE ? statusRole : READY_STATUS_ROLE

function releaseComment({ agent, withOwner }: LeavingAgent, after: TaskState): string {
  const lane = after.statusRole === READY_STATUS_ROLE ? 'The task is back in Ready' : 'The task keeps its column'
  const why = withOwner ? 'because the person it belongs to no longer has access' : 'because it was here through a project'
  return `🔁 ${agent.name || agent.email} is no longer on this list, ${why}. ${lane}${after.assigneeId ? '' : ', unassigned'}.`
}

async function releaseAgentTasks(tx: DetachClient, left: LeavingAgent): Promise<DetachedAgents['tasks']> {
  const { agent, listIds } = left
  // A task the agent can still open through another list is still its to do.
  const unreachable = {
    completed: false,
    lists: {
      some: { id: { in: listIds } },
      none: listVisibilityWhere(agent.id, { includePublic: false, reachesTasks: true }),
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
    if (led) await tx.comment.create({ data: { taskId: before.id, authorId: null, content: releaseComment(left, after) } })
    released.push({ before, after })
  }
  return released
}

/**
 * Delete a person's account, and with it every list seat and project role their agents hold. The
 * agents' own accounts stay: deleting one deletes the lists it owns. Routes call
 * `deleteUserAndDetachAgents`, which also announces it.
 */
export async function deleteUserWithAgentSeats(userId: string): Promise<DetachedAgents> {
  return prisma.$transaction(async tx => {
    // Their projects go with them, and so do the agents everybody had in those (ADEV-1683).
    const ending = await tx.projectMember.findMany({
      where: {
        OR: [{ user: agentsOwnedByWhere([userId]) }, { user: { isAIAgent: true }, project: { ownerId: userId } }],
      },
      select: { userId: true, user: { select: AGENT_SEAT_SELECT }, project: { select: { ownerId: true, lists: { select: { id: true } } } } },
    })
    const leaving = ending.filter(({ user, project }) =>
      getUserRoleInProject({ id: userId }, project) === 'owner' || personalAgentOwnerId(user) === userId)
    await tx.user.delete({ where: { id: userId } })
    // The delete has just emptied their `agentOwnerId`; `registeredBy`, which registering always
    // writes too, still names them.
    const agents = await tx.user.findMany({ where: agentsOwnedByWhere([userId]), select: AGENT_SEAT_SELECT })
    const agentIds = agents.filter(agent => personalAgentOwnerId(agent) === userId).map(agent => agent.id)
    if (agentIds.length > 0) {
      // Before the seats: a project role reaches the project's lists, and so the tasks on them.
      await tx.projectMember.deleteMany({
        where: { userId: { in: agentIds }, project: { ownerId: { notIn: agentIds } } },
      })
    }
    const withThem = await detachDepartedAgents(tx, { personIds: [userId] })
    const leavingIds = [...new Set(leaving.map(row => row.userId))]
    const fromProjects = await detachDepartedAgents(tx, {
      personIds: leavingIds, leftProject: leavingIds, listIds: [...new Set(leaving.flatMap(row => row.project.lists.map(list => list.id)))],
    })
    return { seats: [...withThem.seats, ...fromProjects.seats], tasks: [...withThem.tasks, ...fromProjects.tasks] }
  }, DETACH_TRANSACTION)
}
