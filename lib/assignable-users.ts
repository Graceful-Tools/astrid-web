/**
 * Who a task can be given to: the request and the order (ADEV-961).
 *
 * The options sheet, quick add, task details and list settings each built the
 * `/api/v1/users/search` URL themselves, and the sheet sorted the answer with
 * its own comparator. One builder and one order, so a new parameter or a new
 * rule about who comes first is written once.
 */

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
  /** True for an agent that is a member of one of the task's lists. Absent for people (ADEV-1192). */
  isOnList?: boolean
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

/** Agents first, then the viewer, then everyone else by name. Returns a new array. */
export function sortAssignableUsers<T extends AssignableUser>(users: readonly T[], currentUserId?: string | null): T[] {
  return [...users].sort((a, b) => {
    if (a.isAIAgent && !b.isAIAgent) return -1
    if (!a.isAIAgent && b.isAIAgent) return 1
    if (a.id === currentUserId) return -1
    if (b.id === currentUserId) return 1
    return (a.name || a.email).localeCompare(b.name || b.email)
  })
}

/**
 * Who the picker offers (ADEV-1192, astrid-core CONTRACTS D47). People and connected agents
 * stay. An agent with no connection stays only when it is on one of the task's lists, where it
 * keeps its "Connect to use" row; off the list it is left out.
 */
export function offerableUsers<T extends AssignableUser>(users: readonly T[]): T[] {
  return users.filter(u => !u.isAIAgent || u.isConnected !== false || u.isOnList === true)
}

/** Can a task be given to this one? An agent with no connection cannot (ADEV-414). */
export function isAssignable(user: Pick<AssignableUser, 'isConnected'>): boolean {
  return user.isConnected !== false
}
