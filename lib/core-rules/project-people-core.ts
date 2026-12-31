/**
 * A project's people, asked of astrid-core (ADEV-1581) - server (Node runtime) only.
 *
 * `astrid_rules::project_people` (ADEV-1579) decides who may change who is in a project, who a list's
 * roster names, and what somebody leaving keeps. There is no TypeScript copy and no fallback: when
 * the core cannot answer, these throw and the request fails, because a guess here is a wrong grant.
 */
import { coreRulesDoor } from './agent-connections'
import { coreAccessListFor } from './list-permissions-decider'
import type { ListDecisionQuestion } from '@/lib/list-permissions'

export type ProjectKind = 'ordinary' | 'goalsOnly' | 'githubBacked'
export type ProjectRole = 'owner' | 'admin' | 'member'
export type GivenRole = 'admin' | 'member'

/** The project as the core reads it. */
export interface CoreProject {
  ownerId: string
  members: Array<{ userId: string; role: string }>
}

export type ProjectPeopleChange =
  | { action: 'add'; role: GivenRole; isAgent: boolean }
  | { action: 'setRole'; personId: string; role: GivenRole }
  | { action: 'remove'; personId: string }
  | { action: 'leave' }

export type ProjectPeopleVerdict =
  | { allowed: true }
  | { allowed: false; code: string; status: number }

export interface ProjectPeople {
  role: ProjectRole | null
  canManage: boolean
  people: Array<{ userId: string; role: ProjectRole }>
}

export interface ListRoster {
  fromProject: Array<{ userId: string; role: string; projectRole: ProjectRole; showsEmail: boolean }>
}

/** What somebody taken out of a project keeps, by list id. Asked before the change. */
export interface ProjectDeparture {
  loses: string[]
  stillOnLists: string[]
  alsoRemovable: string[]
}

type CoreList = NonNullable<ListDecisionQuestion['list']>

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

export const projectDeparture = (args: {
  project: CoreProject
  personId: string
  userId: string
  lists: Array<CoreList & { id: string }>
}): ProjectDeparture =>
  ask('projectDeparture', {
    ...args,
    lists: args.lists.map(list => ({ id: list.id, ...coreAccessListFor(list) })),
  })
