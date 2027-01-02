/**
 * Who is in a project: add, invite, change role, remove, leave (ADEV-1581). The one implementation
 * for /api/v1 and MCP. The rules are docs/specs/PROJECT_MEMBERSHIP.md, and astrid-core decides them
 * (lib/core-rules/project-people-core.ts); this file reads, writes and announces.
 *
 * Every change locks the project's row and reads the actor's role after that, in the transaction
 * that writes. So an admin demoted while their request is in flight is refused (row B10), and the
 * same person added twice at once is one row (B5).
 */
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
import { describeMembers, PROJECT_AGENT_COLUMNS, projectAgentOf } from '@/lib/custom-agents/project-agents'
import { UNASSIGNED } from '@/lib/default-assignee'
import { sendProjectInvitationEmail } from '@/lib/email'
import { generateInvitationToken, INVITE_TTL_MS, inviteLimit, invitationUrl } from '@/lib/list-invite'
import { getUserRoleInProject } from '@/lib/list-permissions'
import { projectKind } from '@/lib/list-via-project'
import { createLogger } from '@/lib/logger'
import { getPrisma8 } from '@/lib/prisma8'
import { inProject, onList } from '@/lib/prisma8-access'
import { projectList, type Models } from '@/lib/prisma8-shapes'
import { prisma8Transaction, type Prisma8Transaction } from '@/lib/prisma8-transaction'
import type { ProjectList } from '@/lib/project-lists'
import { canUseProjectMembers } from '@/lib/project-members'
import { SAFE_USER_NAMES } from '@/lib/user-select'
import { giveAssignedToMeFilter } from '@/services/assigned-to-me-filter.service'
import { DETACH_TRANSACTION, detachDepartedAgents } from '@/services/departed-member-agents.service'
import { announceDetachedAgents } from '@/services/departed-member-agents-announce'
import type { MemberActor } from '@/services/list-member.service'
import { announceProjectPeopleChange, ownPeople } from '@/services/project-member-announce'

const log = createLogger('services.project-member')

/** The models, for a query outside a transaction. */
const models = async (): Promise<Models> => (await getPrisma8()).orm.public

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

type LoadedProject = NonNullable<Awaited<ReturnType<typeof loadProject>>>

const INVITATION_COLUMNS = ['id', 'email', 'role', 'createdAt', 'expiresAt'] as const

/** The project as core reads it: a member who is an agent says whose it is (ADEV-1683). */
async function loadProject({ Project }: Models, id: string) {
  const project = await Project
    .where({ id })
    .select('id', 'name', 'ownerId', 'goalsOnly')
    .include('githubBinding', binding => binding.select('projectId'))
    .include('members', members => members
      .select('userId', 'role')
      .include('user', user => user.select(...PROJECT_AGENT_COLUMNS))
      .orderBy([member => member.createdAt.asc(), member => member.id.asc()]))
    .first()
  return project && {
    ...project,
    members: project.members.map(({ userId, role, user }) => ({ userId, role, agent: user ? projectAgentOf(user) : undefined })),
  }
}

/** Hold the project's row until the transaction ends, then read who is in it. */
async function lockProject(tx: Prisma8Transaction, id: string) {
  await tx.orm.public.Project.where({ id }).select('id').forNoKeyUpdate().first()
  return loadProject(tx.orm.public, id)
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

const listsOf = async (db: Models, projectId: string): Promise<ProjectList[]> =>
  db.TaskList
    .with(projectList(db))
    .where({ projectId })
    .orderBy([list => list.createdAt.asc(), list => list.id.asc()])
    .all()

/** Invitations to a project that nobody has answered. */
const pendingInvitations = (db: Models, projectId: string) =>
  db.Invitation.where({ projectId, type: 'PROJECT_SHARING', status: 'PENDING' })

/** People as a roster draws them: two Jons' agents are told apart, and each agent says whose it is. */
const describePeople = async <U extends { id: string; name: string | null; email: string; isAIAgent?: boolean | null }>(
  users: U[],
  projectId: string,
  viewerId: string,
) => describeMembers(await nameProjectAgents(users, projectId), viewerId)

/** A project's people, and its pending invitations for those who may manage them. */
export async function readProjectMembers(projectId: string, viewerId: string) {
  const db = await models()
  const project = await loadProject(db, projectId)
  const people = project && projectPeople({ project, projectKind: projectKind(project), userId: viewerId })
  if (!people?.role) throw new ProjectPeopleRefusal('PROJECT_NOT_FOUND', 404)

  const users = await db.User.where(user => user.id.in(people.people.map(p => p.userId))).select(...SAFE_USER_NAMES).all()
  const byId = new Map((await describePeople(users, projectId, viewerId)).map(user => [user.id, user]))
  const members = people.people.flatMap(({ userId, role }) => {
    const user = byId.get(userId)
    return user ? [{ user, role }] : []
  })
  const { canAddOwnAgent } = people
  if (!people.canManage) return { members, canManage: false, canAddOwnAgent }
  const invitations = await pendingInvitations(db, projectId)
    .where(invitation => invitation.expiresAt.gt(new Date()))
    .select(...INVITATION_COLUMNS)
    .orderBy(invitation => invitation.createdAt.desc())
    .all()
  return { members, invitations, canManage: true, canAddOwnAgent }
}

/**
 * Somebody named by id. An id is easy to come by (it is on every task of a public list) and adding
 * its owner shows their name and address, so it must be somebody whose address the actor may see
 * already: on a list the actor is on, by a seat or as its owner, or in one of the actor's projects.
 */
async function personSharedWith(actorId: string, userId: string) {
  const { ListMember, Project, TaskList, User } = await models()
  const shared =
    (await ListMember.where({ userId }).where(member => member.list.some(onList(actorId))).select('id').first()) ??
    (await TaskList.where({ ownerId: userId }).where(onList(actorId)).select('id').first()) ??
    (await Project.where(inProject(actorId)).where(inProject(userId)).select('id').first())
  return shared && User.where({ id: userId }).select(...SAFE_USER_NAMES).first()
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
  const { User } = await models()
  const user = await User
    .where({ ...named, isAIAgent: true })
    .select('id', 'name', 'email', 'image', ...PROJECT_AGENT_COLUMNS)
    .first()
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
  const project = await loadProject(await models(), projectId)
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
  authorise: (project: LoadedProject | null, tx: Prisma8Transaction) => GivenRole | void | Promise<GivenRole | void>
}) {
  const { projectId, person, actor } = args
  const joined = await prisma8Transaction(async tx => {
    const project = await lockProject(tx, projectId)
    const role = (await args.authorise(project, tx)) ?? args.role
    if (!project) throw new ProjectPeopleRefusal('PROJECT_NOT_FOUND', 404)
    const current = getUserRoleInProject({ id: person.id }, project)
    if (current) return { role: current, project: null }
    await tx.orm.public.ProjectMember.create({ projectId, userId: person.id, role })
    // Whatever was still waiting for them is answered by this.
    await pendingInvitations(tx.orm.public, projectId)
      .where({ email: person.email.toLowerCase() })
      .updateAndCount({ status: 'ACCEPTED', receiverId: person.id })
    return { role, project: { ownerId: project.ownerId, members: [...project.members, { userId: person.id, role }] } }
  })
  if (joined.project) {
    const lists = await listsOf(await models(), projectId)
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
  const { invitation, projectName, token } = await prisma8Transaction(async tx => {
    const project = await lockProject(tx, projectId)
    assertMay(project, actor.id, change)
    const pending = pendingInvitations(tx.orm.public, projectId).where({ email })
    const waiting = await pending
      .where(invitation => invitation.expiresAt.gt(new Date())).select(...INVITATION_COLUMNS).first()
    if (waiting) return { invitation: waiting, projectName: project.name, token: null }
    await pending.updateAndCount({ status: 'EXPIRED' })
    const token = generateInvitationToken()
    const invitation = await tx.orm.public.Invitation.select(...INVITATION_COLUMNS).create({
      projectId, email, type: 'PROJECT_SHARING', status: 'PENDING',
      token, role, senderId: actor.id, expiresAt: new Date(Date.now() + INVITE_TTL_MS),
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
  const { User } = await models()
  const sender = await User.where({ id: senderId }).select('name', 'email').first()
  return joinProject({
    projectId, person, role: 'member', actor: { id: senderId, ...sender },
    authorise: async (project, tx) => {
      // Read here, under the lock: the role or the invitation itself may just have changed.
      const now = await tx.orm.public.Invitation.where({ id }).select('role', 'status', 'expiresAt').first()
      if (!project || now?.status !== 'PENDING' || now.expiresAt <= new Date()) throw invalid()
      const role: GivenRole = now.role === 'admin' ? 'admin' : 'member'
      const change: ProjectPeopleChange = { action: 'add', role, isAgent: false }
      // It is the inviter's grant, so it lasts as long as their right to give it.
      if (!mayChangeProjectPeople({ project, projectKind: projectKind(project), userId: senderId, change }).allowed) throw invalid()
      await tx.orm.public.Invitation.where({ id }).updateAndCount({ status: 'ACCEPTED', receiverId: person.id })
      return role
    },
  })
}

/** What an invitation's page says: the project's name, or null when it can no longer be accepted. */
export async function invitedProjectName(projectId: string | null): Promise<string | null> {
  if (!projectId) return null
  const { Project } = await models()
  return (await Project.where({ id: projectId }).select('name').first())?.name ?? null
}

export async function changeProjectMemberRole(args: { projectId: string; userId: string; role: unknown; actor: MemberActor }) {
  const { projectId, userId, actor } = args
  const role = asRole(args.role)
  const { project, changed } = await prisma8Transaction(async tx => {
    const project = await lockProject(tx, projectId)
    assertMay(project, actor.id, { action: 'setRole', personId: userId, role })
    if (getUserRoleInProject({ id: userId }, project) === role) return { project, changed: false }
    await tx.orm.public.ProjectMember.where({ projectId, userId }).updateAndCount({ role })
    return { project, changed: true }
  })
  const db = await models()
  if (changed) {
    await announceProjectPeopleChange({
      type: 'project_member_updated', projectId, project, lists: await listsOf(db, projectId), personId: userId, role, actor,
    })
  }
  const person = await db.User.where({ id: userId }).select(...SAFE_USER_NAMES).first()
  // Their account was deleted just now, and its place in the project with it.
  if (!person) throw new ProjectPeopleRefusal('PROJECT_MEMBER_NOT_FOUND', 404)
  const [user] = await describePeople([person], projectId, actor.id)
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
  const gone = await prisma8Transaction(async tx => {
    const project = await lockProject(tx, projectId)
    assertMay(project, actor.id, userId === actor.id ? { action: 'leave' } : { action: 'remove', personId: userId })
    const lists = await listsOf(tx.orm.public, projectId)
    // Board columns are the project's own, so the rule is not asked about them.
    const departure = projectDeparture({
      project, personId: userId, userId: actor.id, lists: lists.filter(list => list.listType !== 'status') as never,
    })
    const alsoFrom = args.alsoFromLists ? departure.alsoRemovable : []

    const leaving = [userId, ...departure.agents]
    await tx.orm.public.ProjectMember.where({ projectId }).where(member => member.userId.in(leaving)).deleteAndCount()
    await tx.orm.public.ListMember.where({ userId }).where(member => member.listId.in(alsoFrom)).deleteAndCount()
    const person = await tx.orm.public.User.where({ id: userId }).select('email').first()
    // An older invitation must not be a way back in.
    await pendingInvitations(tx.orm.public, projectId)
      .where({ email: person?.email.toLowerCase() ?? '' })
      .updateAndCount({ status: 'EXPIRED' })
    const detached = await detachDepartedAgents(tx, {
      personIds: leaving, listIds: lists.map(list => list.id), leftProject: leaving,
    })
    const kept = new Set(departure.stillOnLists.filter(id => !alsoFrom.includes(id)))
    // Or those lists would go on handing them every new task, and each task opens for its assignee.
    const lost = lists.map(list => list.id).filter(id => !kept.has(id))
    await tx.orm.public.TaskList
      .where({ defaultAssigneeId: userId }).where(list => list.id.in(lost)).updateAndCount({ defaultAssigneeId: UNASSIGNED })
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
  return prisma8Transaction(async tx => {
    const project = await lockProject(tx, projectId)
    if (!project || !getUserRoleInProject({ id: actor.id }, project)) throw new ProjectPeopleRefusal('PROJECT_NOT_FOUND', 404)
    if (!projectPeople({ project, projectKind: projectKind(project), userId: actor.id }).canManage) {
      throw new ProjectPeopleRefusal('PROJECT_MEMBERS_FORBIDDEN', 403)
    }
    const invitation = await pendingInvitations(tx.orm.public, projectId)
      .where({ id: invitationId })
      .select(...INVITATION_COLUMNS)
      .updateFirst(role ? { role } : { status: 'EXPIRED' })
    if (!invitation) throw new ProjectPeopleRefusal('PROJECT_INVITATION_NOT_FOUND', 404)
    return invitation
  })
}
