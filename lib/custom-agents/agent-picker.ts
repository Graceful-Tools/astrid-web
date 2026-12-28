/**
 * What an assignee picker shows about a personal agent (ADEV-1378): whose it is, which tool it is,
 * what to call it among the people on the list, and whether the person looking may give it work.
 */
import {
  PERSONAL_AGENT_SELECT,
  PERSONAL_AGENT_TYPE,
  loadAgentLists,
  mayGiveWork,
  peopleOn,
  personalAgentKind,
  personalAgentName,
  personalAgentOwnerId,
  type AgentKind,
  type AgentName,
  type AgentRefusalReason,
} from '@/lib/custom-agents/personal-agent'
import { prisma } from '@/lib/prisma'

export interface PickerAgent {
  kind: AgentKind
  owner: { id: string; name: string | null } | null
  name: AgentName
  isMine: boolean
  canAssign: boolean
  /** Why not, when it is known. A client says it with the core's `key`. */
  reason?: AgentRefusalReason
}

/** The personal agents among `users`, by id. On no real list, only its owner may give an agent work. */
export async function pickerAgents(
  users: Array<{ id: string; isAIAgent?: boolean | null; aiAgentType?: string | null }>,
  viewerId: string,
  listIds: readonly string[],
): Promise<Map<string, PickerAgent>> {
  const ids = users.filter(user => user.aiAgentType === PERSONAL_AGENT_TYPE).map(user => user.id)
  if (ids.length === 0) return new Map()
  const [agents, loaded] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: ids } }, select: PERSONAL_AGENT_SELECT }),
    listIds.length > 0 ? loadAgentLists(listIds) : [],
  ])
  const lists = loaded.filter(list => !list.isVirtual)
  const people = [...new Map(lists.flatMap(peopleOn).map(person => [person.id, person])).values()]

  return new Map(agents.map(agent => {
    const ownerId = personalAgentOwnerId(agent)
    const isMine = ownerId === viewerId
    const refused = lists.map(list => mayGiveWork(agent, list, viewerId)).find(verdict => !verdict.allowed)
    const owner = agent.agentOwner ?? people.find(person => person.id === ownerId) ?? null
    return [agent.id, {
      kind: personalAgentKind(agent),
      owner: ownerId ? { id: ownerId, name: owner?.name ?? null } : null,
      name: personalAgentName(agent, people),
      isMine,
      canAssign: lists.length > 0 ? !refused : isMine,
      ...(refused?.reason ? { reason: refused.reason } : {}),
    }]
  }))
}
