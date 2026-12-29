/**
 * Who a task can be given to: the request and the order (ADEV-961).
 *
 * The options sheet, quick add, task details and list settings each built the
 * `/api/v1/users/search` URL themselves, and the sheet sorted the answer with
 * its own comparator. One builder and one order, so a new parameter or a new
 * rule about who comes first is written once.
 */
import type { PickerAgent } from '@/lib/custom-agents/agent-picker'

/** A person or agent the search route returns. */
export interface AssignableUser {
  id: string
  name?: string | null
  email: string
  image?: string | null
  isListMember?: boolean
  accessWarning?: string
  isAIAgent?: boolean
  aiAgentType?: string | null
  /** False for an agent with no connection (ADEV-414). Absent for people. */
  isConnected?: boolean
  /**
   * Is this agent a member of one of the task's lists (ADEV-1192)? Absent for people, and for a
   * task on no list.
   */
  isOnList?: boolean
  /** A person's own agent: whose, which tool, and whether the viewer may give it work (ADEV-1378). */
  agent?: PickerAgent
}

export interface AssignableUsersQuery {
  /** What the person typed. Empty asks for the members of the task's lists. */
  query?: string
  taskId?: string | null
  listIds?: readonly string[] | null
  includeAIAgents?: boolean
}

/** The search route's URL for a query. Parameters with no value are left out. */
export function assignableUsersUrl({ query = '', taskId, listIds, includeAIAgents }: AssignableUsersQuery): string {
  const params = new URLSearchParams({ q: query })
  if (includeAIAgents) params.append('includeAIAgents', 'true')
  if (taskId) params.append('taskId', taskId)
  if (listIds && listIds.length > 0) params.append('listIds', listIds.join(','))
  return `/api/v1/users/search?${params.toString()}`
}

/** Agents first, the viewer's own before the rest, then the viewer, then everyone else by name. Returns a new array. */
export function sortAssignableUsers<T extends AssignableUser>(users: readonly T[], currentUserId?: string | null): T[] {
  return [...users].sort((a, b) => {
    if (a.isAIAgent && !b.isAIAgent) return -1
    if (!a.isAIAgent && b.isAIAgent) return 1
    const mine = Number(b.agent?.isMine ?? false) - Number(a.agent?.isMine ?? false)
    if (mine !== 0) return mine
    if (a.id === currentUserId) return -1
    if (b.id === currentUserId) return 1
    return (a.name || a.email).localeCompare(b.name || b.email)
  })
}

/** `unknown`: it could not be checked (ADEV-1478). */
export type AgentConnection = 'connected' | 'notConnected' | 'unknown'

/** Why an agent cannot be given work. `notYours`: it is somebody's own, and takes no work from this person. */
export type AgentRefusedReason = 'off' | 'notYours' | 'notConnected' | 'connectionUnknown'

export interface AgentFacts {
  off?: boolean
  connection?: AgentConnection
  /** Is it a member of the list being looked at? Absent on no list, a saved filter included. */
  onList?: boolean
  /** A personal agent's own rule (astrid-core `mayGiveWork`). Absent for a shared agent. */
  mayGiveWork?: boolean
}

export interface AgentDecision {
  /** Does a picker show it? */
  visible: boolean
  /** Can it be given work? */
  assignable: boolean
  /**
   * Why not. `notOnList` only hides an agent from that list's picker: the API still takes a shared
   * agent the list does not have (AWTD-887).
   */
  reason?: AgentRefusedReason | 'notOnList'
}

/**
 * The one decision about an agent (ADEV-1476). The server asks it through `agentEligibility`
 * (lib/ai/assignable-agents.ts) and the pickers ask it below. A picker hiding an agent is never the
 * only protection: services/assignee-authorization.ts refuses it as well.
 */
export function decideAgent({ off, connection = 'connected', onList, mayGiveWork }: AgentFacts): AgentDecision {
  const refused: AgentRefusedReason | undefined = off ? 'off'
    : mayGiveWork === false ? 'notYours'
    : connection === 'notConnected' ? 'notConnected'
    : connection === 'unknown' ? 'connectionUnknown'
    : undefined
  const reason = refused ?? (onList === false ? 'notOnList' : undefined)
  return {
    visible: !off && (onList ?? connection !== 'notConnected'),
    assignable: !refused,
    ...(reason ? { reason } : {}),
  }
}

/** What the search route said about an agent. It never returns one that is Off. */
const decide = (user: Pick<AssignableUser, 'isConnected' | 'isOnList' | 'agent'>) => decideAgent({
  connection: user.isConnected === false ? 'notConnected' : 'connected',
  onList: user.isOnList,
  mayGiveWork: user.agent?.canAssign,
})

/**
 * Who the picker offers (ADEV-1190, astrid-core CONTRACTS D47). People stay. On a list, only the
 * agents added in its settings do, connected or not; one with no connection keeps its "Connect to
 * use" row. A task on no list is offered the viewer's connected agents.
 */
export function offerableUsers<T extends AssignableUser>(users: readonly T[]): T[] {
  return users.filter(u => !u.isAIAgent || decide(u).visible)
}

/**
 * Can the viewer give a task to this one? Not to an agent with no connection (ADEV-414), nor to
 * somebody's own agent that takes work from its owner only (ADEV-1381).
 */
export function isAssignable(user: Pick<AssignableUser, 'isConnected' | 'agent'>): boolean {
  return decide(user).assignable
}
