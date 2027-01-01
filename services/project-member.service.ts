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
import { accountForAddress } from '@/lib/auth/proven-address'
import { agentMailboxFromEmail, isCustomAgentEmail } from '@/lib/brand/agent-emails'
import {
  mayChangeProjectPeople,
  projectDeparture,
  projectPeople,
  type GivenRole,
  type ProjectPeopleChange,
} from '@/lib/core-rules/project-people-core'
import { UNASSIGNED } from '@/lib/default-assignee'
import { sendProjectInvitationEmail } from '@/lib/email'
import { generateInvitationToken, INVITE_TTL_MS, inviteLimit, invitationUrl } from '@/lib/list-invite'
import { getUserRoleInProject, listVisibilityWhere } from '@/lib/list-permissions'
import { projectKind } from '@/lib/list-via-project'
import { createLogger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { PROJECT_LIST_SELECT, type ProjectList } from '@/lib/project-lists'
import { canUseProjectMembers } from '@/lib/project-members'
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
  AGENTS_JOIN_LISTS: 'Agents are added to a list, not to a project',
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
  members: { select: { userId: true, role: true }, orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }] },
} satisfies Prisma.ProjectSelect

type LoadedProject = Prisma.ProjectGetPayload<{ select: typeof PROJECT_SELECT }>

const PERSON_SELECT = { id: true, name: true, email: true, image: true } as const
const INVITATION_SELECT = { id: true, email: true, role: true, createdAt: true, expiresAt: true } as const

const loadProject = (db: Db, id: string) => db.project.findUnique({ where: { id }, select: PROJECT_SELECT })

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

/** A project's people, and its pending invitations for those who may manage them. */
export async function readProjectMembers(projectId: string, viewerId: string) {
  const project = await loadProject(prisma, projectId)
  const people = project && projectPeople({ project, projectKind: projectKind(project), userId: viewerId })
  if (!people?.role) throw new ProjectPeopleRefusal('PROJECT_NOT_FOUND', 404)

  const users = await prisma.user.findMany({ where: { id: { in: people.people.map(p => p.userId) } }, select: PERSON_SELECT })
  const byId = new Map(users.map(user => [user.id, user]))
  const members = people.people.flatMap(({ userId, role }) => {
    const user = byId.get(userId)
    return user ? [{ user, role }] : []
  })
  if (!people.canManage) return { members, canManage: false }
  const invitations = await prisma.invitation.findMany({
    where: { projectId, type: 'PROJECT_SHARING', status: 'PENDING', expiresAt: { gt: new Date() } },
    select: INVITATION_SELECT,
    orderBy: { createdAt: 'desc' },
  })
  return { members, invitations, canManage: true }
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
  return shared && prisma.user.findUnique({ where: { id: userId }, select: { ...PERSON_SELECT, isAIAgent: true } })
}

/** One address, trimmed and lower-cased, or null for something that is not one. */
function asAddress(value: unknown): string | null {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null
}

/**
 * Add an account at once, or invite an address that has none, or whose account has not proven it is
 * theirs (ADEV-1626). Somebody already in stays as they are, role included.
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
  // astrid-core takes agents in a project now (ADEV-1682), and needs to be told whose each one is.
  // Until the server does that (ADEV-1683) it answers as it did: PROJECT_MEMBERSHIP.md, R8.
  const agentsJoinLists = () => new ProjectPeopleRefusal('AGENTS_JOIN_LISTS', 400)
  // First, so a stranger learns nothing and spends nothing.
  const project = await loadProject(prisma, projectId)
  assertMay(project, actor.id, add)

  const byId = typeof args.userId === 'string' && args.userId ? args.userId : null
  const email = asAddress(args.email)
  if (byId ? args.email !== undefined : !email) throw new ProjectPeopleRefusal('INVALID_REQUEST', 400)

  let person: Awaited<ReturnType<typeof personSharedWith>>
  if (byId) {
    person = await personSharedWith(actor.id, byId)
    if (!person) throw new ProjectPeopleRefusal('PERSON_NOT_FOUND', 404)
  } else {
    if (isCustomAgentEmail(email) || agentMailboxFromEmail(email)) throw agentsJoinLists()
    // Before the look-up, so the answer cannot be used to test who has an account.
    const limited = await inviteLimit(actor.id)
    if (limited) throw new ProjectPeopleRefusal('INVITE_LIMIT', 429, limited.retryAfterSeconds)
    person = await accountForAddress(email!, id => !!getUserRoleInProject({ id }, project))
    if (!person) return { invitation: await inviteToProject({ projectId, actor, email: email!, change: add, role }) }
  }
  if (person.isAIAgent) throw agentsJoinLists()
  return { member: await joinProject({ projectId, person, role, actor, authorise: now => assertMay(now, actor.id, add) }) }
}

interface JoiningPerson { id: string; name: string | null; email: string; image: string | null }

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
  const { id, name, email, image } = person
  return { user: { id, name, email, image }, role: joined.role }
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
  return { user: await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: PERSON_SELECT }), role }
}

/**
 * Take somebody out, or leave: `userId` is the actor. Access through the project ends on every list
 * at once, and their own agents leave the lists they lost. Seats of their own stay, unless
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

    await tx.projectMember.deleteMany({ where: { projectId, userId } })
    await tx.listMember.deleteMany({ where: { userId, listId: { in: alsoFrom } } })
    const person = await tx.user.findUnique({ where: { id: userId }, select: { email: true } })
    // An older invitation must not be a way back in.
    await tx.invitation.updateMany({
      where: { projectId, type: 'PROJECT_SHARING', status: 'PENDING', email: person?.email.toLowerCase() ?? '' },
      data: { status: 'EXPIRED' },
    })
    const detached = await detachDepartedAgents(tx, { personIds: [userId], listIds: lists.map(list => list.id) })
    const kept = new Set(departure.stillOnLists.filter(id => !alsoFrom.includes(id)))
    // Or those lists would go on handing them every new task, and each task opens for its assignee.
    await tx.taskList.updateMany({
      where: { id: { in: lists.map(list => list.id).filter(id => !kept.has(id)) }, defaultAssigneeId: userId },
      data: { defaultAssigneeId: UNASSIGNED },
    })
    return { project, lists, kept, detached }
  }, DETACH_TRANSACTION)

  const { project, lists, kept, detached } = gone
  await announceProjectPeopleChange({
    type: 'project_member_removed', projectId, lists, personId: userId, role: null, actor,
    project: { ownerId: project.ownerId, members: project.members.filter(member => member.userId !== userId) },
    // Somebody still on one of the lists still sees the board's columns.
    lost: lists.filter(list => !kept.has(list.id) && !(list.listType === 'status' && kept.size > 0)),
  })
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
