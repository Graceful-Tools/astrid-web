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

/**
 * Who the picker offers (ADEV-1190, astrid-core CONTRACTS D47). People stay. On a list, only the
 * agents added in its settings do, connected or not; one with no connection keeps its "Connect to
 * use" row. A task on no list is offered the viewer's connected agents.
 */
export function offerableUsers<T extends AssignableUser>(users: readonly T[]): T[] {
  return users.filter(u => !u.isAIAgent || (u.isOnList ?? u.isConnected !== false))
}

/**
 * Can the viewer give a task to this one? Not to an agent with no connection (ADEV-414), nor to
 * somebody's own agent that takes work from its owner only (ADEV-1381).
 */
export function isAssignable(user: Pick<AssignableUser, 'isConnected' | 'agent'>): boolean {
  return user.isConnected !== false && user.agent?.canAssign !== false
}
