/**
 * Personal agents ("Jon's Claude"), as astrid-core's `personal_agents` rules read them (ADEV-1378,
 * docs/specs/TEAM_AGENTS.md).
 *
 * A personal agent is a Custom Agent: a bot User row with its own key, queue and claims. This file
 * says whose it is, which tool it is and what it is called, and asks core who may give it work and
 * who may put it on a list. The rules are core's alone. When core cannot answer, the answer is no.
 *
 * The owner is `agentOwnerId`. An agent registered before that column has its owner in
 * `aiAgentConfig.registeredBy`, so both are read here and nowhere else. Registration
 * writes both: deleting the owner's account empties the first, and the second still names them.
 */
import { AIAgentConfigSchema, parseUserAIConfig } from '@/lib/ai/user-config-schemas'
import { coreRulesDoor } from '@/lib/core-rules/agent-connections'
import { coreAccessListFor } from '@/lib/core-rules/list-permissions-decider'
import { listPeopleIds } from '@/lib/list-people'
import { PROJECT_ACCESS_INCLUDE } from '@/lib/list-permissions'
import { isAgentKind, type AgentKind } from '@/lib/custom-agents/agent-kinds'
import { prisma } from '@/lib/prisma'

export const PERSONAL_AGENT_TYPE = 'openclaw_worker'

export { AGENT_KINDS, WORK_FROM, isAgentKind, isWorkFrom, type AgentKind, type WorkFrom } from '@/lib/custom-agents/agent-kinds'

export interface AgentPerson { id: string; name?: string | null; email?: string | null }

/** Core's `AgentName`: a chosen name, or the pattern `key` with its arguments. */
export interface AgentName { chosen?: string; key?: string; owner?: string; agent?: string }

/** Core's `Reason`: why not, and the pattern to say it with. */
export interface AgentRefusalReason {
  code: 'cannotEditList' | 'ownerOnly' | 'notYourAgent' | 'notConnected'
  key: string
  owner?: string
}

export interface AgentVerdict { allowed: boolean; reason?: AgentRefusalReason }

/** Everything these rules read from the agent's own row. */
export const PERSONAL_AGENT_SELECT = {
  id: true,
  email: true,
  name: true,
  isAIAgent: true,
  aiAgentType: true,
  aiAgentConfig: true,
  agentOwnerId: true,
  agentKind: true,
  agentChosenName: true,
  agentOwner: { select: { id: true, name: true, email: true } },
} as const

export interface PersonalAgentRow {
  id: string
  email: string
  name: string | null
  isAIAgent?: boolean | null
  aiAgentType?: string | null
  aiAgentConfig?: unknown
  agentOwnerId?: string | null
  agentKind?: string | null
  agentChosenName?: string | null
  agentOwner?: AgentPerson | null
}

export function isPersonalAgent(user: { isAIAgent?: boolean | null; aiAgentType?: string | null } | null | undefined): boolean {
  return !!user?.isAIAgent && user.aiAgentType === PERSONAL_AGENT_TYPE
}

const configOf = (agent: Pick<PersonalAgentRow, 'aiAgentConfig'>) =>
  parseUserAIConfig(agent.aiAgentConfig as string | null | undefined, AIAgentConfigSchema, 'personal agent')

/** Whose agent this is, or null for a person, a shared built-in agent, or an agent with no owner. */
export function personalAgentOwnerId(
  agent: Pick<PersonalAgentRow, 'isAIAgent' | 'aiAgentType' | 'aiAgentConfig' | 'agentOwnerId'> | null | undefined,
): string | null {
  if (!agent || !isPersonalAgent(agent)) return null
  return agent.agentOwnerId ?? configOf(agent).registeredBy ?? null
}

export function personalAgentKind(agent: Pick<PersonalAgentRow, 'agentKind'>): AgentKind {
  return isAgentKind(agent.agentKind) ? agent.agentKind : 'custom'
}

/** The name its owner chose. One registered before kinds goes by the name it was registered with. */
export function personalAgentChosenName(agent: Pick<PersonalAgentRow, 'agentKind' | 'agentChosenName' | 'aiAgentConfig'>): string | null {
  return agent.agentChosenName ?? (agent.agentKind ? null : configOf(agent).agentName ?? null)
}

/**
 * Core's `PersonalAgent`, on a list where its owner's choice is `workFrom`, in a project where it is
 * `projectWorkFrom`. Core says which of the two counts. `owner` is the record to name them by.
 */
export function coreAgent(agent: PersonalAgentRow, { workFrom, projectWorkFrom, owner = agent.agentOwner }: {
  workFrom?: string | null
  projectWorkFrom?: string | null
  owner?: AgentPerson | null
} = {}) {
  return {
    id: agent.id,
    ownerId: personalAgentOwnerId(agent) ?? '',
    owner: owner ?? null,
    kind: personalAgentKind(agent),
    name: personalAgentChosenName(agent),
    workFrom: workFrom ?? null,
    projectWorkFrom: projectWorkFrom ?? null,
  }
}

/**
 * The owner as `people` know them. Somebody there only through the project is known without their
 * address (rule R9), and the agent's own record of its owner would give it away.
 */
const ownerAmong = (agent: PersonalAgentRow, people: readonly AgentPerson[]): AgentPerson | null =>
  people.find(person => person.id === personalAgentOwnerId(agent)) ?? agent.agentOwner ?? null

function ask<T>(kind: string, request: object): T | null {
  try {
    const reply = JSON.parse(coreRulesDoor(kind)?.(JSON.stringify({ kind, ...request })) ?? 'null') as { ok?: boolean; value?: T } | null
    return reply?.ok === true && reply.value !== undefined ? reply.value : null
  } catch {
    return null
  }
}

const PERSON_SELECT = { id: true, name: true, email: true } as const
const MEMBER_SELECT = { select: { ...PERSON_SELECT, isAIAgent: true } } as const

/** Who is on a list and in its project, as {@link peopleOn} reads them. */
export const PEOPLE_LIST_SELECT = {
  ownerId: true,
  owner: { select: PERSON_SELECT },
  listMembers: { select: { userId: true, user: MEMBER_SELECT } },
  project: {
    select: { ownerId: true, owner: { select: PERSON_SELECT }, members: { select: { userId: true, user: MEMBER_SELECT } } },
  },
} as const

/** The list as both rules read it, with each member's name for telling two Jons apart. */
export const AGENT_LIST_SELECT = {
  id: true,
  name: true,
  color: true,
  isVirtual: true,
  ownerId: true,
  privacy: true,
  publicListType: true,
  listType: true,
  owner: { select: PERSON_SELECT },
  listMembers: { select: { userId: true, role: true, agentWorkFrom: true, user: MEMBER_SELECT } },
  project: {
    select: {
      ...PROJECT_ACCESS_INCLUDE.project.select,
      owner: { select: PERSON_SELECT },
      members: { select: { userId: true, role: true, agentWorkFrom: true, user: MEMBER_SELECT } },
    },
  },
} as const

export type AgentList = NonNullable<Awaited<ReturnType<typeof loadAgentLists>>>[number]

export function loadAgentLists(listIds: readonly string[]) {
  return prisma.taskList.findMany({ where: { id: { in: [...listIds] } }, select: AGENT_LIST_SELECT })
}

/** As much of a list as says who is on it. */
export interface PeopleList {
  ownerId: string
  owner: AgentPerson | null
  listMembers: Array<MemberOfList>
  /** Its people are on the list too (ADEV-1683). Null for a list in no project. */
  project: { ownerId: string; owner: AgentPerson | null; members: Array<MemberOfList> } | null
}

interface MemberOfList { userId: string; user: (AgentPerson & { isAIAgent?: boolean | null }) | null }

/**
 * The people on a list, by a seat or through its project, for a name that has to be told apart from
 * theirs. Somebody who is there only through the project comes without an address: a guest on the
 * list may not learn it (rule R9), and a name can be made of one.
 */
export function peopleOn(list: PeopleList): AgentPerson[] {
  const among = (owner: AgentPerson | null | undefined, members: MemberOfList[]) =>
    [...(owner ? [owner] : []), ...members.flatMap(({ user }) => (user && !user.isAIAgent ? [user] : []))]
  const own = among(list.owner, list.listMembers).map(({ id, name, email }) => ({ id, name, email }))
  const throughProject = among(list.project?.owner, list.project?.members ?? []).map(({ id, name }) => ({ id, name }))
  // The first of each: the list's own record of somebody, before the project's.
  const people = new Map<string, AgentPerson>()
  for (const person of [...own, ...throughProject]) if (!people.has(person.id)) people.set(person.id, person)
  return [...people.values()]
}

/** Is this agent, or its owner, on the list? Anybody else there learns nothing about that owner. */
export const knownOn = (agent: PersonalAgentRow, list: PeopleList): boolean => {
  const on = listPeopleIds(list)
  const ownerId = personalAgentOwnerId(agent)
  return on.includes(agent.id) || (!!ownerId && on.includes(ownerId))
}

/** May `actorId` give this agent work on this list? */
export function mayGiveWork(agent: PersonalAgentRow, list: AgentList, actorId: string): AgentVerdict {
  const choiceIn = (members?: Array<{ userId: string; agentWorkFrom: string }>) =>
    members?.find(row => row.userId === agent.id)?.agentWorkFrom
  const people = peopleOn(list)
  const known = knownOn(agent, list)
  return ask<AgentVerdict>('mayGiveWork', {
    agent: coreAgent(agent, {
      workFrom: choiceIn(list.listMembers),
      projectWorkFrom: choiceIn(list.project?.members),
      owner: known ? ownerAmong(agent, people) : null,
    }),
    list: coreAccessListFor(list as never),
    actorId,
    people: known ? people : [],
  }) ?? { allowed: false }
}

/** May `actorId` put this agent on this list? Their own, where they can edit; admins get no exception. */
export function mayAddAgent(agent: PersonalAgentRow, list: AgentList, actorId: string): AgentVerdict {
  return ask<AgentVerdict>('mayAddAgent', { agent: coreAgent(agent), list: coreAccessListFor(list as never), actorId }) ?? { allowed: false }
}

/** What to call the agent among `people`. */
export function personalAgentName(agent: PersonalAgentRow, people: AgentPerson[] = []): AgentName {
  return ask<AgentName>('personalAgentName', { agent: coreAgent(agent, { owner: ownerAmong(agent, people) }), people }) ?? { chosen: agent.name ?? undefined }
}

/** The patterns; the screens' own words sit beside them in nested groups. */
type AgentStrings = Record<string, string | object>

/** Core's key (`agents.personal.only_owner`) in a language, with its arguments. */
export async function agentPhrase(
  phrase: { key?: string; owner?: string; agent?: string },
  locale?: string | null,
): Promise<string | null> {
  const key = phrase.key?.replace(/^agents\.personal\./, '')
  if (!key) return null
  // Imported here: the queue reads this file on every poll, and a poll says nothing in any language.
  const { loadMessages, renderLocale } = await import('@/lib/i18n/user-locale')
  const messages = await loadMessages(renderLocale(locale))
  const pattern = (messages.personalAgents as AgentStrings)[key]
  if (typeof pattern !== 'string') return null
  return pattern.replace(/\{(owner|agent)\}/g, (_match, name: 'owner' | 'agent') => phrase[name] ?? '')
}

/** The agent's name as text, for `User.name`. On a list, agent-names.ts tells it from the others there. */
export async function agentDisplayName(agent: PersonalAgentRow, locale?: string | null): Promise<string> {
  const name = personalAgentName(agent)
  return name.chosen ?? (await agentPhrase(name, locale)) ?? agent.name ?? agent.email
}

export const AGENT_REFUSAL_CODES = {
  ownerOnly: 'AGENT_OWNER_ONLY',
  cannotEditList: 'AGENT_CANNOT_EDIT_LIST',
  notYourAgent: 'AGENT_NOT_YOURS',
  notConnected: 'AGENT_NOT_CONNECTED',
} as const

export interface AgentRefusal {
  ok: false
  status: 403
  error: string
  code: (typeof AGENT_REFUSAL_CODES)[keyof typeof AGENT_REFUSAL_CODES]
  /** Core's reason, for a client that says it in the reader's own language. */
  reason: AgentRefusalReason
}

export async function agentRefusal(verdict: AgentVerdict): Promise<AgentRefusal> {
  const reason = verdict.reason ?? { code: 'ownerOnly' as const, key: 'agents.personal.only_owner_no_name' }
  return {
    ok: false,
    status: 403,
    error: (await agentPhrase(reason)) ?? 'You cannot give work to this agent',
    code: AGENT_REFUSAL_CODES[reason.code],
    reason,
  }
}

/** The refusal as a response body. */
export const agentRefusalBody = ({ error, code, reason }: AgentRefusal) => ({ error, code, reason })

/**
 * May `actorId` give this agent work on every one of these lists? One no is enough. On no list there
 * is nobody but the owner to say yes. The picker shows this answer and the server enforces it.
 */
export function mayGiveWorkOn(agent: PersonalAgentRow, lists: readonly AgentList[], actorId: string): AgentVerdict {
  if (lists.length === 0) return { allowed: actorId === personalAgentOwnerId(agent) }
  return lists.map(list => mayGiveWork(agent, list, actorId)).find(verdict => !verdict.allowed) ?? { allowed: true }
}

/** The server's refusal, or null when {@link mayGiveWorkOn} says yes. */
export async function refuseAgentWork(agent: PersonalAgentRow, actorId: string, listIds: readonly string[]): Promise<AgentRefusal | null> {
  const lists = listIds.length > 0 ? await loadAgentLists(listIds) : []
  // Lists were named and none exists: not the same as a task on no list.
  if (listIds.length > 0 && lists.length === 0) return agentRefusal({ allowed: false })
  const verdict = mayGiveWorkOn(agent, lists, actorId)
  return verdict.allowed ? null : agentRefusal(verdict)
}

/** The personal agent with this id or address, or null when it is a person or a shared agent. */
export async function findPersonalAgent(where: { id: string } | { email: string }): Promise<PersonalAgentRow | null> {
  const user = await prisma.user.findUnique({ where, select: PERSONAL_AGENT_SELECT })
  return user && isPersonalAgent(user) ? user : null
}

/**
 * Whoever starts a list can put only their own agents on it, as a member or as its default. Returns
 * the refusal when `ids` or `emails` holds somebody else's.
 */
export async function refuseOthersAgents(
  actorId: string,
  named: { ids?: Array<string | null | undefined>; emails?: string[] },
): Promise<AgentRefusal | null> {
  const ids = (named.ids ?? []).filter((id): id is string => typeof id === 'string' && id !== actorId)
  const emails = named.emails ?? []
  if (ids.length === 0 && emails.length === 0) return null
  const agents = await prisma.user.findMany({
    where: { isAIAgent: true, aiAgentType: PERSONAL_AGENT_TYPE, OR: [{ id: { in: ids } }, { email: { in: emails } }] },
    select: PERSONAL_AGENT_SELECT,
  })
  return agents.some(agent => isPersonalAgent(agent) && personalAgentOwnerId(agent) !== actorId)
    ? agentRefusal({ allowed: false, reason: { code: 'notYourAgent', key: 'agents.personal.not_your_agent' } })
    : null
}

/**
 * Somebody is adding the account at `email` to a list. `null` when it is not a personal agent, so the
 * list's own rule decides; otherwise core's answer, which a list admin does not get round.
 */
export async function agentMembership(email: string, listId: string, actorId: string): Promise<AgentVerdict | null> {
  const agent = await findPersonalAgent({ email })
  if (!agent) return null
  const [list] = await loadAgentLists([listId])
  return list ? mayAddAgent(agent, list, actorId) : { allowed: false }
}

/** A list's default assignee is about to change. Refused when it is an agent this person may not give work to. */
export async function refuseDefaultAssignee(args: {
  listId: string
  before: string | null | undefined
  after: unknown
  actorId: string
}): Promise<AgentRefusal | null> {
  const { listId, before, after, actorId } = args
  if (typeof after !== 'string' || after === before || after === actorId || after === 'unassigned') return null
  const agent = await findPersonalAgent({ id: after })
  return agent ? refuseAgentWork(agent, actorId, [listId]) : null
}
