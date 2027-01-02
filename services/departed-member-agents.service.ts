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
import { TESTING_STATUS_ROLE } from '@/lib/board-presets'
import { AGENT_SEAT_COLUMNS, agentOwnerStillOnList, type SeatList } from '@/lib/custom-agents/agent-list-seats'
import { personalAgentOwnerId } from '@/lib/custom-agents/personal-agent'
import { UNASSIGNED } from '@/lib/default-assignee'
import { getUserRoleInProject } from '@/lib/list-permissions'
import { agentOwnedByOneOf, assignedTo, offList, onList } from '@/lib/prisma8-access'
import { seatList } from '@/lib/prisma8-shapes'
import { prisma8Transaction, type Prisma8Transaction } from '@/lib/prisma8-transaction'
import { assigneeIdsOf } from '@/lib/task-assignees'
import { READY_STATUS_ROLE, WAITING_STATUS_ROLE } from '@/lib/task-status'
import { CLAIM_ORIGIN_CLEARED } from '@/lib/tasks/v1-task-working'

/** Room for an agent holding many tasks; a transaction has ten seconds otherwise. */
export const DETACH_TRANSACTION = { timeout: 30_000 } as const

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
async function resetDepartedDefaults(tx: Prisma8Transaction, personIds: string[], listIds?: string[]): Promise<void> {
  const theirs = tx.orm.public.TaskList.where((list, tools) => tools.fns.or(
    ...personIds.map(id => tools.fns.and(list.defaultAssigneeId.eq(id), offList(id)(list, tools)))))
  await (listIds ? theirs.where(list => list.id.in(listIds)) : theirs).updateAndCount({ defaultAssigneeId: UNASSIGNED })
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
  tx: Prisma8Transaction,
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
    const agents = await tx.orm.public.User
      .where({ isAIAgent: true }).where(user => user.id.in(leftProject)).select('id', 'name', 'email').all()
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
async function endAgentSeats(tx: Prisma8Transaction, personIds: string[], listIds?: string[]): Promise<DetachedAgents['seats']> {
  const { ListMember, TaskList, User } = tx.orm.public

  // SQL narrows and the parsed owner decides.
  const candidates = await User
    .where(agentOwnedByOneOf(personIds))
    .where(user => listIds ? user.listMemberships.some(seat => seat.listId.in(listIds)) : user.listMemberships.some())
    .select(...AGENT_SEAT_COLUMNS)
    .all()
  const people = new Set(personIds)
  const owned = new Map<string, { agent: SeatedAgent; ownerId: string }>()
  for (const candidate of candidates) {
    const ownerId = personalAgentOwnerId(candidate)
    const { id, name, email } = candidate
    if (ownerId && people.has(ownerId)) owned.set(id, { agent: { id, name, email }, ownerId })
  }
  if (owned.size === 0) return []

  const theirSeats = ListMember.where(seat => seat.userId.in([...owned.keys()]))
  const held = await (listIds ? theirSeats.where(seat => seat.listId.in(listIds)) : theirSeats)
    .select('userId')
    .include('list', seatList(tx.orm.public))
    .all()
  const seats = held.flatMap(({ userId, list }) => {
    const { agent, ownerId } = owned.get(userId)!
    // A seat always has its list; the types cannot say so.
    return !list || agentOwnerStillOnList(ownerId, list) ? [] : [{ agent, list }]
  })

  for (const { agent, list } of seats) {
    await ListMember.where({ listId: list.id, userId: agent.id }).deleteAndCount()
    // Or the list would go on handing it every new task.
    await TaskList.where({ id: list.id, defaultAssigneeId: agent.id }).updateAndCount({ defaultAssigneeId: null })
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

async function releaseAgentTasks(tx: Prisma8Transaction, left: LeavingAgent): Promise<DetachedAgents['tasks']> {
  const { agent, listIds } = left
  const { Comment, Task } = tx.orm.public
  // A task the agent can still open through another list is still its to do.
  const unreachable = Task
    .where({ completed: false })
    .where(task => task.lists.some(list => list.id.in(listIds)))
    .where(task => task.lists.none(onList(agent.id)))

  await unreachable.where({ handoffReturnAssigneeId: agent.id }).updateAndCount({ handoffReturnAssigneeId: null })

  const held = await unreachable
    .where(assignedTo(agent.id))
    .select('id', 'statusRole', 'completed', 'assigneeId', 'assigneeIds')
    .all()

  const released: DetachedAgents['tasks'] = []
  for (const { assigneeIds: everyone, ...before } of held) {
    const assigneeIds = assigneeIdsOf({ assigneeId: before.assigneeId, assigneeIds: everyone?.filter(id => id !== null) })
      .filter(id => id !== agent.id)
    // Helping on somebody else's task: it stays where it is, with them.
    const led = before.assigneeId === agent.id
    const after: TaskState = {
      ...before,
      assigneeId: assigneeIds[0] ?? null,
      statusRole: led ? laneAfterRelease(before.statusRole) : before.statusRole,
    }
    const written = await Task
      .where({ id: before.id, completed: false, assigneeId: before.assigneeId })
      .updateAndCount({
        assigneeId: after.assigneeId,
        assigneeIds,
        statusRole: after.statusRole,
        ...(led
          ? { claimLeaseExpiresAt: null, claimHeartbeatAt: null, claimHolderId: null, claimWorkerId: null, ...CLAIM_ORIGIN_CLEARED }
          : {}),
      })
    if (written === 0) continue
    if (led) await Comment.select('id').create({ taskId: before.id, authorId: null, content: releaseComment(left, after) })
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
  return prisma8Transaction(async tx => {
    const { ProjectMember, User } = tx.orm.public
    // Their projects go with them, and so do the agents everybody had in those (ADEV-1683).
    const ending = await ProjectMember
      .where((member, { fns }) => fns.or(
        member.user.some(agentOwnedByOneOf([userId])),
        fns.and(member.user.some({ isAIAgent: true }), member.project.some({ ownerId: userId })),
      ))
      .select('userId')
      .include('user', user => user.select(...AGENT_SEAT_COLUMNS))
      .include('project', project => project.select('ownerId').include('lists', lists => lists.select('id')))
      .all()
    const leaving = ending.filter(({ user, project }) =>
      getUserRoleInProject({ id: userId }, project) === 'owner' || personalAgentOwnerId(user) === userId)
    const deleted = await User.where({ id: userId }).select('id').deleteFirst()
    if (!deleted) throw new Error(`Account ${userId} was already deleted`)
    // The delete has just emptied their `agentOwnerId`; `registeredBy`, which registering always
    // writes too, still names them.
    const agents = await User.where(agentOwnedByOneOf([userId])).select(...AGENT_SEAT_COLUMNS).all()
    const agentIds = agents.filter(agent => personalAgentOwnerId(agent) === userId).map(agent => agent.id)
    if (agentIds.length > 0) {
      // Before the seats: a project role reaches the project's lists, and so the tasks on them.
      await ProjectMember
        .where(member => member.userId.in(agentIds))
        .where(member => member.project.some(project => project.ownerId.notIn(agentIds)))
        .deleteAndCount()
    }
    const withThem = await detachDepartedAgents(tx, { personIds: [userId] })
    const leavingIds = [...new Set(leaving.map(row => row.userId))]
    const fromProjects = await detachDepartedAgents(tx, {
      personIds: leavingIds, leftProject: leavingIds, listIds: [...new Set(leaving.flatMap(row => row.project?.lists.map(list => list.id) ?? []))],
    })
    return { seats: [...withThem.seats, ...fromProjects.seats], tasks: [...withThem.tasks, ...fromProjects.tasks] }
  }, DETACH_TRANSACTION)
}
