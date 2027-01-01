/**
 * A project's people, asked of astrid-core (ADEV-1581) - by the server, and by the browser once the
 * app shell has loaded its rules door (ADEV-1582).
 *
 * `astrid_rules::project_people` (ADEV-1579) decides who may change who is in a project, who a list's
 * roster names, who a move gives or takes access, and what somebody leaving keeps. There is no
 * TypeScript copy and no fallback: when the core cannot answer, these throw and the request or the
 * screen says it failed, because a guess here is a wrong grant.
 */
import { coreRulesDoor } from './agent-connections'
import { coreAccessListFor } from './list-permissions-decider'
import type { ListDecisionQuestion } from '@/lib/list-permissions'

export type ProjectKind = 'ordinary' | 'goalsOnly' | 'githubBacked'
export type ProjectRole = 'owner' | 'admin' | 'member'
export type GivenRole = 'admin' | 'member'

/** Whose an agent is. With neither field nobody can say, and then nobody may add it (ADEV-1682). */
export interface CoreProjectAgent {
  /** One of the built-in agents, which belong to nobody. */
  shared?: boolean
  /** The person a personal agent belongs to. */
  ownerId?: string
}

/** The project as the core reads it. A member with no `agent` is a person. */
export interface CoreProject {
  ownerId: string
  members: Array<{ userId: string; role: string; agent?: CoreProjectAgent }>
}

/** What an answer says of an agent in the project. */
export interface ProjectAgentRow {
  /** Null for a shared one. */
  ownerId: string | null
  /** The reader's own. */
  isMine: boolean
}

export type ProjectPeopleChange =
  | { action: 'add'; role: GivenRole; isAgent: boolean; agent?: CoreProjectAgent }
  | { action: 'setRole'; personId: string; role: GivenRole }
  | { action: 'remove'; personId: string }
  | { action: 'leave' }

export type ProjectPeopleVerdict =
  | { allowed: true }
  | { allowed: false; code: string; status: number }

export interface ProjectPeople {
  role: ProjectRole | null
  canManage: boolean
  /** May the reader bring their own agent in? Anybody in the project may. */
  canAddOwnAgent: boolean
  people: Array<{ userId: string; role: ProjectRole; agent?: ProjectAgentRow }>
}

/** One person on a list, and what the reader may do to them. */
export interface RosterPerson {
  userId: string
  /** What they can do on this list: the higher of the next two. */
  role: string
  projectRole: ProjectRole | null
  /** The role of their own seat here, when they have one. */
  listRole: string | null
  /** Their own seat gives them more than the project does. */
  adminOnList: boolean
  showsEmail: boolean
  listRoleChoices: Array<{ role: GivenRole; seat: GivenRole | null }>
  canRemove: boolean
  canRemoveSeat: boolean
  projectRoleChoices: GivenRole[]
  canRemoveFromProject: boolean
  /** Set for an agent that is here through the project. */
  agent?: ProjectAgentRow
}

/** Who is on a list, in the two groups the Membership tab draws. */
export interface ListRoster {
  fromProject: Array<RosterPerson & { projectRole: ProjectRole }>
  onlyOnList: RosterPerson[]
  canAddToList: boolean
  canAddToProject: boolean
  canAddOwnAgentToProject: boolean
  /** What "Leave" means for the reader here; null when they cannot. */
  leave: 'list' | 'project' | null
}

/** Whose access changes when lists go from one project to another, by person. */
export interface ProjectAccessChange {
  gains: string[]
  loses: string[]
  roleChanges: string[]
  /** How many to name before counting the rest. */
  namesShown: number
}

/** What somebody taken out of a project keeps, by list id. Asked before the change. */
export interface ProjectDeparture {
  loses: string[]
  stillOnLists: string[]
  alsoRemovable: string[]
  /** Of the lists they stay on, the ones the remover may not take them off. */
  notRemovable: string[]
  /** Their own agents in the project, which go out of it in the same step. */
  agents: string[]
}

type CoreList = NonNullable<ListDecisionQuestion['list']>
export type NamedList = CoreList & { id: string }

function ask<T>(kind: string, request: object): T {
  const runJson = coreRulesDoor(kind)
  if (!runJson) throw new Error(`astrid-core is not loaded, so ${kind} has no answer`)
  const reply = JSON.parse(runJson(JSON.stringify({ kind, ...request }))) as {
    ok: boolean
    value?: T
    error?: { kind?: string }
  }
  if (!reply.ok || !reply.value) throw new Error(`astrid-core refused ${kind}: ${reply.error?.kind ?? 'no value'}`)
  return reply.value
}

export const mayChangeProjectPeople = (args: {
  project: CoreProject
  projectKind: ProjectKind
  userId: string
  change: ProjectPeopleChange
}): ProjectPeopleVerdict => ask('projectPeopleChange', args)

export const projectPeople = (args: {
  project: CoreProject
  projectKind: ProjectKind
  userId: string
}): ProjectPeople => ask('projectPeople', args)

/** Who is on a list, for `userId`. `list` carries its project with the people in it. */
export const listRoster = (args: { list: CoreList; projectKind: ProjectKind; userId: string }): ListRoster =>
  ask('listRoster', { ...args, list: coreAccessListFor(args.list) })

const namedLists = (lists: NamedList[]) => lists.map(list => ({ id: list.id, ...coreAccessListFor(list) }))

/**
 * Who gains and who loses access when `lists` move `from` one project `to` another; null is no
 * project. Every list of a project going to null is the project being deleted. Board columns are not
 * passed: they are the project's own.
 */
export const projectAccessChange = (args: {
  lists: NamedList[]
  from: CoreProject | null
  to: CoreProject | null
}): ProjectAccessChange => ask('projectAccessChange', { ...args, lists: namedLists(args.lists) })

export const projectDeparture = (args: {
  project: CoreProject
  personId: string
  userId: string
  lists: NamedList[]
}): ProjectDeparture => ask('projectDeparture', { ...args, lists: namedLists(args.lists) })
