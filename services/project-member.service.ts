/**
 * Who is in a project: add, invite, change role, remove, leave (ADEV-1581). The one implementation
 * for /api/v1 and MCP. The rules are docs/specs/PROJECT_MEMBERSHIP.md, and astrid-core decides them
 * (lib/core-rules/project-people-core.ts); this file reads, writes and announces.
 *
 * Every change locks the project's row and reads the actor's role after that, in the transaction
 * that writes. So an admin demoted while their request is in flight is refused (row B10), and the
 * same person added twice at once is one row (B5).
 */
import type { Prisma } from '@prisma/client'
import { ensureAgentUser } from '@/lib/ai/ensure-agent-user'
import { accountForAddress } from '@/lib/auth/proven-address'
import { agentMailboxFromEmail, isCustomAgentEmail } from '@/lib/brand/agent-emails'
import {
  mayChangeProjectPeople,
  projectDeparture,
  projectPeople,
  type CoreProjectAgent,
  type GivenRole,
  type ProjectPeopleChange,
} from '@/lib/core-rules/project-people-core'
import { nameProjectAgents } from '@/lib/custom-agents/agent-names'
import { describeMembers, PROJECT_AGENT_SELECT, projectAgentOf } from '@/lib/custom-agents/project-agents'
import { UNASSIGNED } from '@/lib/default-assignee'
import { sendProjectInvitationEmail } from '@/lib/email'
import { generateInvitationToken, INVITE_TTL_MS, inviteLimit, invitationUrl } from '@/lib/list-invite'
import { getUserRoleInProject, listVisibilityWhere } from '@/lib/list-permissions'
import { projectKind } from '@/lib/list-via-project'
import { createLogger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { PROJECT_LIST_SELECT, type ProjectList } from '@/lib/project-lists'
import { canUseProjectMembers } from '@/lib/project-members'
import { giveAssignedToMeFilter } from '@/services/assigned-to-me-filter.service'
import { DETACH_TRANSACTION, detachDepartedAgents } from '@/services/departed-member-agents.service'
import { announceDetachedAgents } from '@/services/departed-member-agents-announce'
import type { MemberActor } from '@/services/list-member.service'
import { announceProjectPeopleChange, ownPeople } from '@/services/project-member-announce'

const log = createLogger('services.project-member')

type Db = Prisma.TransactionClient | typeof prisma

const REFUSALS: Record<string, string> = {
  PROJECT_NOT_FOUND: 'Project not found',
  PROJECT_MEMBERS_FORBIDDEN: 'Only the project owner or a project admin can change who is in it',
  PROJECT_OWNER_FIXED: "The project's owner cannot leave, be removed or change role",
  PROJECT_MEMBER_NOT_FOUND: 'That person is not in this project',
  AGENT_NOT_YOURS: 'You can only add your own agent',
  AGENTS_ARE_MEMBERS: 'An agent is always a member of a project, never an admin',
  PROJECT_MEMBERS_ON_GITHUB: 'GitHub decides who is on this board. Add people there',
  PROJECT_IS_GOALS_ONLY: "This project only holds one list's goals. Add people to the list",
  PERSON_NOT_FOUND: 'No such person among the people you share a list or project with. Add them by email address',
  PROJECT_INVITATION_NOT_FOUND: 'Invitation not found',
  INVITATION_NOT_VALID: 'This invitation is no longer valid. Ask for a new one',
  INVALID_REQUEST: 'Send one of userId or email, and a role of "admin" or "member"',
  INVITE_LIMIT: 'Too many invitations. Please try again later.',
}

/** A refused change. `status` and `code` are the API's; the message is safe to show. */
export class ProjectPeopleRefusal extends Error {
  constructor(readonly code: string, readonly status: number, readonly retryAfterSeconds?: number) {
    super(REFUSALS[code] ?? 'This change is not allowed')
    this.name = 'ProjectPeopleRefusal'
  }
}

const PROJECT_SELECT = {
  id: true, name: true, ownerId: true, goalsOnly: true,
  githubBinding: { select: { projectId: true } },
  members: {
    select: { userId: true, role: true, user: { select: PROJECT_AGENT_SELECT } },
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
  },
} satisfies Prisma.ProjectSelect

type LoadedProject = NonNullable<Awaited<ReturnType<typeof loadProject>>>

const PERSON_SELECT = { id: true, name: true, email: true, image: true, isAIAgent: true } as const
const INVITATION_SELECT = { id: true, email: true, role: true, createdAt: true, expiresAt: true } as const

/** The project as core reads it: a member who is an agent says whose it is (ADEV-1683). */
async function loadProject(db: Db, id: string) {
  const project = await db.project.findUnique({ where: { id }, select: PROJECT_SELECT })
  return project && {
    ...project,
    members: project.members.map(({ userId, role, user }) => ({ userId, role, agent: projectAgentOf(user) })),
  }
}

/** Hold the project's row until the transaction ends, then read who is in it. */
async function lockProject(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${id} FOR NO KEY UPDATE`
  return loadProject(tx, id)
}

function assertMay(project: LoadedProject | null, userId: string, change: ProjectPeopleChange): asserts project {
  if (!project) throw new ProjectPeopleRefusal('PROJECT_NOT_FOUND', 404)
  const verdict = mayChangeProjectPeople({ project, projectKind: projectKind(project), userId, change })
  if (!verdict.allowed) throw new ProjectPeopleRefusal(verdict.code, verdict.status)
}

const asRole = (role: unknown): GivenRole => {
  if (role === 'admin' || role === 'member') return role
  throw new ProjectPeopleRefusal('INVALID_REQUEST', 400)
}

const listsOf = (db: Db, projectId: string): Promise<ProjectList[]> =>
  db.taskList.findMany({ where: { projectId }, select: PROJECT_LIST_SELECT, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })

/** People as a roster draws them: two Jons' agents are told apart, and each agent says whose it is. */
const describePeople = async <U extends { id: string; name: string | null; email: string; isAIAgent?: boolean | null }>(
  users: U[],
  projectId: string,
  viewerId: string,
) => describeMembers(await nameProjectAgents(users, projectId), viewerId)

/** A project's people, and its pending invitations for those who may manage them. */
export async function readProjectMembers(projectId: string, viewerId: string) {
  const project = await loadProject(prisma, projectId)
  const people = project && projectPeople({ project, projectKind: projectKind(project), userId: viewerId })
  if (!people?.role) throw new ProjectPeopleRefusal('PROJECT_NOT_FOUND', 404)

  const users = await prisma.user.findMany({ where: { id: { in: people.people.map(p => p.userId) } }, select: PERSON_SELECT })
  const byId = new Map((await describePeople(users, projectId, viewerId)).map(user => [user.id, user]))
  const members = people.people.flatMap(({ userId, role }) => {
    const user = byId.get(userId)
    return user ? [{ user, role }] : []
  })
  const { canAddOwnAgent } = people
  if (!people.canManage) return { members, canManage: false, canAddOwnAgent }
  const invitations = await prisma.invitation.findMany({
    where: { projectId, type: 'PROJECT_SHARING', status: 'PENDING', expiresAt: { gt: new Date() } },
    select: INVITATION_SELECT,
    orderBy: { createdAt: 'desc' },
  })
  return { members, invitations, canManage: true, canAddOwnAgent }
}

/**
 * Somebody named by id. An id is easy to come by (it is on every task of a public list) and adding
 * its owner shows their name and address, so it must be somebody whose address the actor may see
 * already: on a list the actor is on, by a seat or as its owner, or in one of the actor's projects.
 */
async function personSharedWith(actorId: string, userId: string) {
  const actorsLists = listVisibilityWhere(actorId, { includePublic: false, reachesTasks: true })
  const inProject = (id: string) => ({ OR: [{ ownerId: id }, { members: { some: { userId: id } } }] })
  const shared =
    (await prisma.listMember.findFirst({ where: { userId, list: actorsLists }, select: { id: true } })) ??
    (await prisma.taskList.findFirst({ where: { AND: [{ ownerId: userId }, actorsLists] }, select: { id: true } })) ??
    (await prisma.project.findFirst({ where: { AND: [inProject(actorId), inProject(userId)] }, select: { id: true } }))
  return shared && prisma.user.findUnique({ where: { id: userId }, select: PERSON_SELECT })
}

/**
 * The agent being added, or null for anything that may be a person. Any id or address of an agent is
 * answered by core's rule alone, whoever asks: somebody else's agent and an address no agent has get
 * the same refusal, so neither says which accounts exist.
 */
async function agentNamed(named: { id: string } | { email: string }): Promise<{
  agent: CoreProjectAgent
  /** Runs once the actor is known to be allowed. */
  account: () => Promise<JoiningPerson | null>
} | null> {
  const user = await prisma.user.findFirst({
    where: { ...named, isAIAgent: true }, select: { ...PERSON_SELECT, ...PROJECT_AGENT_SELECT },
  })
  if (user) {
    const { id, name, email, image, isAIAgent } = user
    return { agent: projectAgentOf(user) ?? {}, account: async () => ({ id, name, email, image, isAIAgent }) }
  }
  if (!('email' in named) || !agentMailboxFromEmail(named.email)) return null
  const { email } = named
  if (isCustomAgentEmail(email)) return { agent: {}, account: async () => null }
  // A built-in agent nobody has used here yet has no account until now.
  return {
    agent: { shared: true },
    account: async () => {
      const made = await ensureAgentUser(email)
      return made && { ...made, email, isAIAgent: true }
    },
  }
}

/** One address, trimmed and lower-cased, or null for something that is not one. */
function asAddress(value: unknown): string | null {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null
}

/**
 * Add an account at once, or invite an address that has none, or whose account has not proven it is
 * theirs (ADEV-1626). Somebody already in stays as they are, role included.
 *
 * An agent joins at once too (ADEV-1683): a shared one by whoever manages the project, a personal one
 * by its owner alone, whatever their role. It is always a member, and only its owner gives it work
 * until they say otherwise (`projectWorkFrom`).
 */
export async function addProjectMember(args: {
  projectId: string
  actor: MemberActor
  userId?: unknown
  email?: unknown
  role?: unknown
}) {
  const { projectId, actor } = args
  const role = asRole(args.role ?? 'member')
  const add: ProjectPeopleChange = { action: 'add', role, isAgent: false }
  // First, so a stranger learns nothing and spends nothing.
  const project = await loadProject(prisma, projectId)
  if (!project || !getUserRoleInProject({ id: actor.id }, project)) throw new ProjectPeopleRefusal('PROJECT_NOT_FOUND', 404)

  const byId = typeof args.userId === 'string' && args.userId ? args.userId : null
  const email = asAddress(args.email)
  const valid = byId ? args.email === undefined : !!email

  const agent = valid ? await agentNamed(byId ? { id: byId } : { email: email! }) : null
  if (agent) {
    const addAgent: ProjectPeopleChange = { action: 'add', role, isAgent: true, agent: agent.agent }
    assertMay(project, actor.id, addAgent)
    const person = await agent.account()
    if (!person) throw new ProjectPeopleRefusal('PERSON_NOT_FOUND', 404)
    const member = await joinProject({ projectId, person, role, actor, authorise: now => assertMay(now, actor.id, addAgent) })
    await giveAssignedToMeFilter(actor.id)
    return { member }
  }

  assertMay(project, actor.id, add)
  if (!valid) throw new ProjectPeopleRefusal('INVALID_REQUEST', 400)

  let person: Awaited<ReturnType<typeof personSharedWith>>
  if (byId) {
    person = await personSharedWith(actor.id, byId)
    if (!person) throw new ProjectPeopleRefusal('PERSON_NOT_FOUND', 404)
  } else {
    // Before the look-up, so the answer cannot be used to test who has an account.
    const limited = await inviteLimit(actor.id)
    if (limited) throw new ProjectPeopleRefusal('INVITE_LIMIT', 429, limited.retryAfterSeconds)
    person = await accountForAddress(email!, id => !!getUserRoleInProject({ id }, project))
    if (!person) return { invitation: await inviteToProject({ projectId, actor, email: email!, change: add, role }) }
  }
  return { member: await joinProject({ projectId, person, role, actor, authorise: now => assertMay(now, actor.id, add) }) }
}

interface JoiningPerson { id: string; name: string | null; email: string; image: string | null; isAIAgent?: boolean | null }

/** Put somebody in the project, and tell everyone. `authorise` runs under the lock and may throw. */
async function joinProject(args: {
  projectId: string
  person: JoiningPerson
  role: GivenRole
  actor: MemberActor
  authorise: (project: LoadedProject | null, tx: Prisma.TransactionClient) => GivenRole | void | Promise<GivenRole | void>
}) {
  const { projectId, person, actor } = args
  const joined = await prisma.$transaction(async tx => {
    const project = await lockProject(tx, projectId)
    const role = (await args.authorise(project, tx)) ?? args.role
    if (!project) throw new ProjectPeopleRefusal('PROJECT_NOT_FOUND', 404)
    const current = getUserRoleInProject({ id: person.id }, project)
    if (current) return { role: current, project: null }
    await tx.projectMember.create({ data: { projectId, userId: person.id, role } })
    // Whatever was still waiting for them is answered by this.
    await tx.invitation.updateMany({
      where: { projectId, type: 'PROJECT_SHARING', status: 'PENDING', email: person.email.toLowerCase() },
      data: { status: 'ACCEPTED', receiverId: person.id },
    })
    return { role, project: { ownerId: project.ownerId, members: [...project.members, { userId: person.id, role }] } }
  })
  if (joined.project) {
    const lists = await listsOf(prisma, projectId)
    await announceProjectPeopleChange({
      type: 'project_member_added', projectId, project: joined.project, lists, personId: person.id, role: joined.role, actor,
      gained: lists.filter(list => !ownPeople(list).includes(person.id)),
    })
  }
  const { id, name, email, image, isAIAgent } = person
  const [user] = await describePeople([{ id, name, email, image, isAIAgent }], projectId, actor.id)
  return { user, role: joined.role }
}

/** One pending invitation per address: asking again answers with it, and sends nothing. */
async function inviteToProject(args: {
  projectId: string
  actor: MemberActor
  email: string
  role: GivenRole
  change: ProjectPeopleChange
}) {
  const { projectId, actor, email, role, change } = args
  const { invitation, projectName, token } = await prisma.$transaction(async tx => {
    const project = await lockProject(tx, projectId)
    assertMay(project, actor.id, change)
    const pending = { projectId, email, type: 'PROJECT_SHARING', status: 'PENDING' } as const
    const waiting = await tx.invitation.findFirst({
      where: { ...pending, expiresAt: { gt: new Date() } }, select: INVITATION_SELECT,
    })
    if (waiting) return { invitation: waiting, projectName: project.name, token: null }
    await tx.invitation.updateMany({ where: pending, data: { status: 'EXPIRED' } })
    const token = generateInvitationToken()
    const invitation = await tx.invitation.create({
      data: { ...pending, token, role, senderId: actor.id, expiresAt: new Date(Date.now() + INVITE_TTL_MS) },
      select: INVITATION_SELECT,
    })
    return { invitation, projectName: project.name, token }
  })
  if (token) {
    // Best-effort, as for a list: the row is what makes the link work, and it can be sent again.
    try {
      await sendProjectInvitationEmail({
        to: email, inviterName: actor.name || actor.email || 'Someone', projectName, role, invitationUrl: invitationUrl(token),
      })
    } catch (err) {
      log.error({ err }, 'Failed to send a project invitation email')
    }
  }
  return invitation
}

/** Join through an invitation. The caller has checked that it was sent to this person's address. */
export async function acceptProjectInvitation(args: {
  invitation: { id: string; projectId: string | null; senderId: string | null }
  person: JoiningPerson
}) {
  const { invitation: { id, projectId, senderId }, person } = args
  const invalid = () => new ProjectPeopleRefusal('INVITATION_NOT_VALID', 410)
  if (!projectId || !senderId || !(await canUseProjectMembers(senderId))) throw invalid()
  const sender = await prisma.user.findUnique({ where: { id: senderId }, select: { name: true, email: true } })
  return joinProject({
    projectId, person, role: 'member', actor: { id: senderId, ...sender },
    authorise: async (project, tx) => {
      // Read here, under the lock: the role or the invitation itself may just have changed.
      const now = await tx.invitation.findUnique({ where: { id }, select: { role: true, status: true, expiresAt: true } })
      if (!project || now?.status !== 'PENDING' || now.expiresAt <= new Date()) throw invalid()
      const role: GivenRole = now.role === 'admin' ? 'admin' : 'member'
      const change: ProjectPeopleChange = { action: 'add', role, isAgent: false }
      // It is the inviter's grant, so it lasts as long as their right to give it.
      if (!mayChangeProjectPeople({ project, projectKind: projectKind(project), userId: senderId, change }).allowed) throw invalid()
      await tx.invitation.update({ where: { id }, data: { status: 'ACCEPTED', receiverId: person.id } })
      return role
    },
  })
}

/** What an invitation's page says: the project's name, or null when it can no longer be accepted. */
export async function invitedProjectName(projectId: string | null): Promise<string | null> {
  if (!projectId) return null
  return (await prisma.project.findUnique({ where: { id: projectId }, select: { name: true } }))?.name ?? null
}

export async function changeProjectMemberRole(args: { projectId: string; userId: string; role: unknown; actor: MemberActor }) {
  const { projectId, userId, actor } = args
  const role = asRole(args.role)
  const { project, changed } = await prisma.$transaction(async tx => {
    const project = await lockProject(tx, projectId)
    assertMay(project, actor.id, { action: 'setRole', personId: userId, role })
    if (getUserRoleInProject({ id: userId }, project) === role) return { project, changed: false }
    await tx.projectMember.update({ where: { projectId_userId: { projectId, userId } }, data: { role } })
    return { project, changed: true }
  })
  if (changed) {
    await announceProjectPeopleChange({
      type: 'project_member_updated', projectId, project, lists: await listsOf(prisma, projectId), personId: userId, role, actor,
    })
  }
  const [user] = await describePeople([await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: PERSON_SELECT })], projectId, actor.id)
  return { user, role }
}

/**
 * Take somebody out, or leave: `userId` is the actor. Access through the project ends on every list
 * at once, their own agents leave the project with them (ADEV-1683) and the lists they lost, and work
 * those agents can no longer open goes back to Ready. Seats of their own stay, unless
 * `alsoFromLists`, which takes those the actor may manage. Answers with the lists they are still on.
 */
export async function removeProjectMember(args: { projectId: string; userId: string; alsoFromLists?: boolean; actor: MemberActor }) {
  const { projectId, userId, actor } = args
  const gone = await prisma.$transaction(async tx => {
    const project = await lockProject(tx, projectId)
    assertMay(project, actor.id, userId === actor.id ? { action: 'leave' } : { action: 'remove', personId: userId })
    const lists = await listsOf(tx, projectId)
    // Board columns are the project's own, so the rule is not asked about them.
    const departure = projectDeparture({
      project, personId: userId, userId: actor.id, lists: lists.filter(list => list.listType !== 'status') as never,
    })
    const alsoFrom = args.alsoFromLists ? departure.alsoRemovable : []

    const leaving = [userId, ...departure.agents]
    await tx.projectMember.deleteMany({ where: { projectId, userId: { in: leaving } } })
    await tx.listMember.deleteMany({ where: { userId, listId: { in: alsoFrom } } })
    const person = await tx.user.findUnique({ where: { id: userId }, select: { email: true } })
    // An older invitation must not be a way back in.
    await tx.invitation.updateMany({
      where: { projectId, type: 'PROJECT_SHARING', status: 'PENDING', email: person?.email.toLowerCase() ?? '' },
      data: { status: 'EXPIRED' },
    })
    const detached = await detachDepartedAgents(tx, {
      personIds: leaving, listIds: lists.map(list => list.id), leftProject: leaving,
    })
    const kept = new Set(departure.stillOnLists.filter(id => !alsoFrom.includes(id)))
    // Or those lists would go on handing them every new task, and each task opens for its assignee.
    await tx.taskList.updateMany({
      where: { id: { in: lists.map(list => list.id).filter(id => !kept.has(id)) }, defaultAssigneeId: userId },
      data: { defaultAssigneeId: UNASSIGNED },
    })
    return { project, lists, kept, detached, agents: departure.agents }
  }, DETACH_TRANSACTION)

  const { project, lists, kept, detached, agents } = gone
  const left = new Set([userId, ...agents])
  const announceGone = (personId: string, stillOn: Set<string>) => announceProjectPeopleChange({
    type: 'project_member_removed', projectId, lists, personId, role: null, actor,
    project: { ownerId: project.ownerId, members: project.members.filter(member => !left.has(member.userId)) },
    // Somebody still on one of the lists still sees the board's columns.
    lost: lists.filter(list => !stillOn.has(list.id) && !(list.listType === 'status' && stillOn.size > 0)),
  })
  await announceGone(userId, kept)
  for (const agentId of agents) {
    // A seat that ended with its owner's access is announced with the others below.
    await announceGone(agentId, new Set(lists.filter(list => ownPeople(list).includes(agentId)).map(list => list.id)))
  }
  await announceDetachedAgents(detached, actor)
  return { stillOnLists: lists.filter(list => kept.has(list.id)).map(({ id, name }) => ({ id, name })) }
}

/** Change a pending invitation's role, or cancel it with `role: null`. */
export async function changeProjectInvitation(args: {
  projectId: string
  invitationId: string
  role: unknown
  actor: MemberActor
}) {
  const { projectId, invitationId, actor } = args
  const role = args.role === null ? null : asRole(args.role)
  return prisma.$transaction(async tx => {
    const project = await lockProject(tx, projectId)
    if (!project || !getUserRoleInProject({ id: actor.id }, project)) throw new ProjectPeopleRefusal('PROJECT_NOT_FOUND', 404)
    if (!projectPeople({ project, projectKind: projectKind(project), userId: actor.id }).canManage) {
      throw new ProjectPeopleRefusal('PROJECT_MEMBERS_FORBIDDEN', 403)
    }
    const { count } = await tx.invitation.updateMany({
      where: { id: invitationId, projectId, type: 'PROJECT_SHARING', status: 'PENDING' },
      data: role ? { role } : { status: 'EXPIRED' },
    })
    if (count === 0) throw new ProjectPeopleRefusal('PROJECT_INVITATION_NOT_FOUND', 404)
    return tx.invitation.findUniqueOrThrow({ where: { id: invitationId }, select: INVITATION_SELECT })
  })
}
