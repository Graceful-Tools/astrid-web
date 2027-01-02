/**
 * Being on a list through its project (ADEV-1581, rule R4 of docs/specs/PROJECT_MEMBERSHIP.md).
 *
 * Nobody is taken off one list of a project they are in, and nobody leaves just one: they are on
 * every list in it. Every route that ends a list seat asks here when there is no seat to end.
 */
import { getUserRoleInProject, hasExplicitListRole, type ListLike } from '@/lib/list-permissions'
import { listRoster, type ProjectKind, type ProjectRole } from '@/lib/core-rules/project-people-core'
import { nameAgents } from '@/lib/custom-agents/agent-names'
import { describeMembers, type MemberAgent } from '@/lib/custom-agents/project-agents'
import { getPrisma8 } from '@/lib/prisma8'
import { canUseProjectMembers } from '@/lib/project-members'
import { SAFE_USER_NAMES } from '@/lib/user-select'

/** The refusal as a response body, sent with a 409. */
export const MEMBER_VIA_PROJECT_BODY = {
  error: 'They are on this list through its project. Take them out of the project instead.',
  code: 'MEMBER_VIA_PROJECT',
} as const

/** The same, said to somebody leaving. */
export const LEAVE_VIA_PROJECT_BODY = {
  error: 'You are on this list through its project. Leave the project instead.',
  code: MEMBER_VIA_PROJECT_BODY.code,
} as const

export class MemberViaProjectError extends Error {
  readonly code = MEMBER_VIA_PROJECT_BODY.code
  constructor() {
    super(`${MEMBER_VIA_PROJECT_BODY.error} (${MEMBER_VIA_PROJECT_BODY.code})`)
  }
}

/** This person's role in the project the list is in, or null: no project, or not in it. */
export async function projectRoleOnList(listId: string, userId: string): Promise<ProjectRole | null> {
  const db = await getPrisma8()
  const list = await db.orm.public.TaskList
    .where({ id: listId })
    .select('id')
    .include('project', project => project
      .select('ownerId')
      .include('members', members => members.where({ userId }).select('userId', 'role')))
    .first()
  return getUserRoleInProject({ id: userId }, list?.project)
}

/** Throws for somebody who is here only through the project. The caller has found no seat of theirs. */
export async function assertNotOnlyViaProject(listId: string, userId: string): Promise<void> {
  if (await projectRoleOnList(listId, userId)) throw new MemberViaProjectError()
}

export interface ProjectMemberOnList {
  /** `agent` says whose it is, for a personal agent (ADEV-1683). */
  user: { id: string; name: string | null; image: string | null; email?: string; isAIAgent: boolean; agent?: MemberAgent }
  projectRole: ProjectRole
  /** What they can do on this list: the higher of the project's role and their own seat. */
  role: string
}

/** What sort of project it is, where that decides who may be added to it. */
export const projectKind = (project: { githubBinding: unknown; goalsOnly: boolean }): ProjectKind =>
  project.githubBinding ? 'githubBacked' : project.goalsOnly ? 'goalsOnly' : 'ordinary'

export interface ProjectOfList {
  id: string
  name: string
  kind: ProjectKind
}

/**
 * `project` beside `projectMembers` (ADEV-1582): the name the roster's group is headed with, and what
 * core needs to say what the reader may do. Somebody on this one list cannot read the project itself.
 * Undefined wherever there are no project people to head.
 */
export async function projectOfRoster(
  list: ListLike,
  projectMembers: ProjectMemberOnList[] | undefined,
): Promise<ProjectOfList | undefined> {
  if (!projectMembers?.length || !list.project?.id) return undefined
  const db = await getPrisma8()
  const project = await db.orm.public.Project
    .where({ id: list.project.id })
    .select('id', 'name', 'goalsOnly')
    .include('githubBinding', binding => binding.select('projectId'))
    .first()
  return project ? { id: project.id, name: project.name, kind: projectKind(project) } : undefined
}

/**
 * `projectMembers` for a list's roster: everybody on it because they are in its project. Undefined
 * while the viewer does not have the feature. Empty for a list in no project, and for somebody who
 * only browses a public list (R10).
 *
 * astrid-core says whose address the viewer may see (R9): somebody on this one list is not shown the
 * address of a person who is here only through the project. The key is then left out. An agent's
 * address says which agent it is and belongs to nobody, so it is always there.
 */
export async function projectMembersOfList(
  list: ListLike & { id: string },
  viewerId: string,
): Promise<ProjectMemberOnList[] | undefined> {
  if (!(await canUseProjectMembers(viewerId))) return undefined
  if (!list.project || !hasExplicitListRole({ id: viewerId }, list)) return []
  // The kind of project decides what may be done to people, not who they are.
  const { fromProject } = listRoster({ list, projectKind: 'ordinary', userId: viewerId })
  const db = await getPrisma8()
  const users = await db.orm.public.User
    .where(user => user.id.in(fromProject.map(person => person.userId)))
    .select(...SAFE_USER_NAMES)
    .all()
  const described = await describeMembers(await nameAgents(users, [list.id]), viewerId)
  const byId = new Map(described.map(user => [user.id, user]))
  return fromProject.flatMap(({ userId, projectRole, role, showsEmail }) => {
    const user = byId.get(userId)
    if (!user) return []
    const { email, ...person } = user
    return [{ user: showsEmail || person.isAIAgent ? { ...person, email } : person, projectRole, role }]
  })
}
