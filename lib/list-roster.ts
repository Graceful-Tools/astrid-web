/**
 * A list's roster on the client (ADEV-1582): `GET /api/v1/lists/:id/members` put to astrid-core.
 *
 * The answer names two sets of people, `members` (seats and invitations) and `projectMembers`
 * (everybody here through the project). astrid-core's `listRoster` sorts them into the two groups the
 * Membership tab draws and says what the reader may do to each; nothing here or in a component
 * decides it. This file only turns ids back into names and photos.
 */
import { apiCall } from "@/lib/api"
import {
  listRoster,
  mayChangeProjectPeople,
  type CoreProject,
  type CoreProjectAgent,
  type GivenRole,
  type ListRoster,
  type NamedList,
  type ProjectKind,
  type ProjectPeopleChange,
  type ProjectRole,
  type RosterPerson,
} from "@/lib/core-rules/project-people-core"

/** A row of `members`: a seat, the owner first, or an invitation still waiting. */
export interface ListMemberRow {
  id: string
  name?: string | null
  /** Absent for somebody whose address the reader may not see. */
  email?: string
  image?: string | null
  role: string
  isAIAgent?: boolean
  type: "member" | "invite"
}

/** What a row says of an agent, and how core is told whose it is (ADEV-1683). */
interface AgentMark {
  isAIAgent?: boolean
  /** A personal agent's. `owner` is null when nobody can say whose it is. */
  agent?: { owner: { id: string } | null }
}

/** Undefined for a person. An agent that is nobody's own is one of the built-in ones. */
export function coreAgentOf(user: AgentMark | null | undefined): CoreProjectAgent | undefined {
  if (!user?.isAIAgent) return undefined
  if (!user.agent) return { shared: true }
  return user.agent.owner ? { ownerId: user.agent.owner.id } : {}
}

interface ProjectMemberRow {
  user: { id: string; name: string | null; image: string | null; email?: string } & AgentMark
  projectRole: ProjectRole
  role: string
}

export interface ListMembersAnswer {
  members?: ListMemberRow[]
  projectMembers?: ProjectMemberRow[]
  project?: { id: string; name: string; kind: ProjectKind }
}

type RosterList = { id: string; privacy?: string | null; publicListType?: string | null; listType?: string | null }

export interface RosterEntry extends RosterPerson {
  person: ListMemberRow
}

export interface DrawnRoster extends Omit<ListRoster, "fromProject" | "onlyOnList"> {
  project: { id: string; name: string }
  fromProject: RosterEntry[]
  onlyOnList: RosterEntry[]
  /** Invitations to this one list. */
  invitations: ListMemberRow[]
  /** Invitations to the whole project, when they came with its people. A list's roster reads them itself. */
  projectInvitations?: ProjectInvitation[]
}

export interface ProjectInvitation { id: string; email: string; role: string }

/** `GET /api/v1/projects/:id/members`. */
export interface ProjectMembersAnswer {
  members: Array<{ user: ProjectMemberRow["user"]; role: ProjectRole }>
  /** Only for those who may manage the project's people. */
  invitations?: ProjectInvitation[]
  canManage: boolean
  /** May the reader bring their own agent in? */
  canAddOwnAgent?: boolean
}

export async function fetchProjectMembers(projectId: string, signal?: AbortSignal): Promise<ProjectMembersAnswer> {
  return (await apiCall(`/api/v1/projects/${projectId}/members`, { signal })).json()
}

export async function fetchListMembers(listId: string, signal?: AbortSignal): Promise<ListMembersAnswer> {
  return (await apiCall(`/api/v1/lists/${listId}/members`, { signal })).json()
}

const seated = (answer: ListMembersAnswer) => (answer.members ?? []).filter(row => row.type === "member")

/** The project's people as core reads them, or null for a list in no project. */
export function projectOfAnswer(answer: ListMembersAnswer): CoreProject | null {
  const people = answer.projectMembers ?? []
  const owner = people.find(person => person.projectRole === "owner")
  if (!owner) return null
  return {
    ownerId: owner.user.id,
    members: people.filter(person => person !== owner)
      .map(person => ({ userId: person.user.id, role: person.projectRole, agent: coreAgentOf(person.user) })),
  }
}

/** The list with who sits on it, as core reads it. */
export function listOfAnswer(list: RosterList, answer: ListMembersAnswer): NamedList {
  const rows = seated(answer)
  return {
    id: list.id,
    ownerId: rows.find(row => row.role === "owner")?.id ?? "",
    privacy: list.privacy ?? "PRIVATE",
    publicListType: list.publicListType ?? null,
    listType: list.listType ?? null,
    listMembers: rows.filter(row => row.role !== "owner").map(row => ({ userId: row.id, role: row.role })),
  }
}

/** Everybody the answer names, by id. */
export function peopleOfAnswer(answer: ListMembersAnswer): Map<string, ListMemberRow> {
  const people = new Map<string, ListMemberRow>()
  for (const { user, role } of answer.projectMembers ?? []) people.set(user.id, { ...user, role, type: "member" })
  for (const row of seated(answer)) people.set(row.id, row)
  return people
}

/** The two groups, or null when the list is in no project the reader is told about. */
export function drawnRoster(list: RosterList, answer: ListMembersAnswer, userId: string): DrawnRoster | null {
  const project = projectOfAnswer(answer)
  if (!project || !answer.project) return null
  const { fromProject, onlyOnList, ...rest } = listRoster({
    list: { ...listOfAnswer(list, answer), project },
    projectKind: answer.project.kind,
    userId,
  })
  const people = peopleOfAnswer(answer)
  const named = (row: RosterPerson): RosterEntry[] => {
    const person = people.get(row.userId)
    return person ? [{ ...row, person }] : []
  }
  return {
    ...rest,
    project: { id: answer.project.id, name: answer.project.name },
    fromProject: fromProject.flatMap(named),
    onlyOnList: onlyOnList.flatMap(named),
    invitations: (answer.members ?? []).filter(row => row.type === "invite"),
  }
}

const GIVEN_ROLES: GivenRole[] = ["member", "admin"]

/**
 * The project's own people, in the shape the roster draws (ADEV-1632): one group and no list, so
 * nothing about a seat. astrid-core answers each choice, by the verdict the server asks it for. Whether
 * somebody may be added also depends on the kind of project, which the server has read: `canManage`.
 */
export function projectRoster(
  project: { id: string; name: string },
  { members, invitations = [], canManage, canAddOwnAgent = false }: ProjectMembersAnswer,
  userId: string,
): DrawnRoster {
  const people: CoreProject = {
    ownerId: members.find(({ role }) => role === "owner")?.user.id ?? "",
    members: members.filter(({ role }) => role !== "owner").map(({ user, role }) => ({ userId: user.id, role, agent: coreAgentOf(user) })),
  }
  const may = (change: ProjectPeopleChange) =>
    mayChangeProjectPeople({ project: people, projectKind: "ordinary", userId, change }).allowed
  return {
    project,
    fromProject: members.map(({ user, role }) => ({
      userId: user.id,
      person: { ...user, role, type: "member" },
      role,
      projectRole: role,
      listRole: null,
      adminOnList: false,
      showsEmail: true,
      listRoleChoices: [],
      canRemove: false,
      canRemoveSeat: false,
      projectRoleChoices: GIVEN_ROLES.filter(next => may({ action: "setRole", personId: user.id, role: next })),
      // Your own row offers Leave, not Remove.
      canRemoveFromProject: user.id !== userId && may({ action: "remove", personId: user.id }),
    })),
    onlyOnList: [],
    invitations: [],
    projectInvitations: invitations,
    canAddToList: false,
    canAddToProject: canManage,
    canAddOwnAgentToProject: canAddOwnAgent,
    leave: may({ action: "leave" }) ? "project" : null,
  }
}
