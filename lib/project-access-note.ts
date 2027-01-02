/**
 * What a project change does to people's access, worked out before it is made (ADEV-1582): moving a
 * list in, out or across, deleting a project, and taking somebody out of one. astrid-core answers
 * who; this reads the current people from the server and puts their names to the ids.
 */
import {
  projectAccessChange,
  projectDeparture,
  type CoreProject,
  type NamedList,
  type ProjectAccessChange,
} from "@/lib/core-rules/project-people-core"
import { fetchProjects, type ClientProject } from "@/lib/client-projects"
import { coreAgentOf, fetchListMembers, listOfAnswer, peopleOfAnswer, projectOfAnswer } from "@/lib/list-roster"

type MovingList = Parameters<typeof listOfAnswer>[0]

/** Whose access changes, by name. */
export interface NamedAccessChange extends Omit<ProjectAccessChange, "roleChanges"> {
  /** A project going away counts its people instead of naming them. */
  deletesProject: boolean
}

export type AccessQuestion =
  | { kind: "move"; list: MovingList; toProjectId: string | null }
  | { kind: "delete"; projectId: string }

export interface NamedDeparture {
  loses: string[]
  stillOn: string[]
  alsoRemovable: string[]
  notRemovable: string[]
  /** Their own agents, which leave the project with them. */
  agents: string[]
}

const coreProject = (project: ClientProject): CoreProject => ({
  ownerId: project.ownerId ?? "",
  members: (project.members ?? [])
    .map(member => ({ userId: member.userId, role: member.role ?? "member", agent: coreAgentOf(member.user) })),
})

/** A project's lists. Its board columns are its own and come and go with it. */
const listsOf = (project: ClientProject): Array<NamedList & { name: string }> =>
  (project.lists ?? [])
    .filter(list => list.listType !== "status")
    .map(list => ({
      id: list.id,
      name: list.name ?? "",
      ownerId: list.ownerId ?? "",
      privacy: list.privacy ?? "PRIVATE",
      publicListType: list.publicListType ?? null,
      listType: list.listType ?? null,
      listMembers: (list.listMembers ?? []).map(member => ({ userId: member.userId, role: member.role ?? "member" })),
    }))

const shownName = (person?: { name?: string | null; email?: string | null } | null) => person?.name || person?.email || ""

async function freshProject(projectId: string): Promise<ClientProject> {
  const project = (await fetchProjects()).find(candidate => candidate.id === projectId)
  if (!project) throw new Error("That project is gone, or no longer shared with this person")
  return project
}

export async function readAccessChange(question: AccessQuestion, signal?: AbortSignal): Promise<NamedAccessChange> {
  if (question.kind === "delete") {
    const project = await freshProject(question.projectId)
    const { gains, loses, namesShown } = projectAccessChange({ lists: listsOf(project), from: coreProject(project), to: null })
    return { gains, loses, namesShown, deletesProject: true }
  }
  const [answer, to] = await Promise.all([
    fetchListMembers(question.list.id, signal),
    question.toProjectId ? freshProject(question.toProjectId) : null,
  ])
  const names = new Map([...peopleOfAnswer(answer)].map(([id, person]) => [id, shownName(person)]))
  if (to?.ownerId) names.set(to.ownerId, shownName(to.owner))
  for (const member of to?.members ?? []) names.set(member.userId, shownName(member.user))
  const change = projectAccessChange({
    lists: [listOfAnswer(question.list, answer)],
    from: projectOfAnswer(answer),
    to: to && coreProject(to),
  })
  const named = (ids: string[]) => ids.map(id => names.get(id) || id)
  return { gains: named(change.gains), loses: named(change.loses), namesShown: change.namesShown, deletesProject: false }
}

/** What `personId` keeps and loses on leaving, by list name. */
export async function readDeparture(args: { projectId: string; personId: string; userId: string }): Promise<NamedDeparture> {
  const project = await freshProject(args.projectId)
  const lists = listsOf(project)
  const answer = projectDeparture({ project: coreProject(project), personId: args.personId, userId: args.userId, lists })
  const named = (ids: string[]) => ids.map(id => lists.find(list => list.id === id)?.name ?? "")
  return {
    loses: named(answer.loses),
    stillOn: named(answer.stillOnLists),
    alsoRemovable: named(answer.alsoRemovable),
    notRemovable: named(answer.notRemovable),
    agents: answer.agents.map(id => shownName(project.members?.find(member => member.userId === id)?.user) || id),
  }
}
