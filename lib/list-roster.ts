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
  type CoreProject,
  type ListRoster,
  type NamedList,
  type ProjectKind,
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

interface ProjectMemberRow {
  user: { id: string; name: string | null; image: string | null; email?: string }
  projectRole: "owner" | "admin" | "member"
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
  /** Invitations to this one list. The project's own are read from the project. */
  invitations: ListMemberRow[]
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
    members: people.filter(person => person !== owner).map(person => ({ userId: person.user.id, role: person.projectRole })),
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
