/**
 * Agents that are in a project (ADEV-1683, rule R8 of docs/specs/PROJECT_MEMBERSHIP.md).
 *
 * A project member row is an account like any other. astrid-core also has to know which accounts are
 * agents and whose each one is: it decides who may add one, change it and take it out. A personal
 * agent sent without its owner would be read as a shared one, so both answers are made here.
 */
import type { CoreProjectAgent } from '@/lib/core-rules/project-people-core'
import {
  PERSONAL_AGENT_SELECT,
  isPersonalAgent,
  personalAgentKind,
  personalAgentOwnerId,
  type AgentKind,
  type PersonalAgentRow,
} from '@/lib/custom-agents/personal-agent'
import { prisma } from '@/lib/prisma'

/** What {@link projectAgentOf} reads from the account. */
export const PROJECT_AGENT_SELECT = {
  isAIAgent: true, aiAgentType: true, aiAgentConfig: true, agentOwnerId: true,
} as const

/** `PROJECT_AGENT_SELECT` for a Prisma 8 query. */
export const PROJECT_AGENT_COLUMNS = ['isAIAgent', 'aiAgentType', 'aiAgentConfig', 'agentOwnerId'] as const

/** The account as core reads it in a project: nothing for a person, and for an agent, whose it is. */
export function projectAgentOf(
  user: Pick<PersonalAgentRow, 'isAIAgent' | 'aiAgentType' | 'aiAgentConfig' | 'agentOwnerId'>,
): CoreProjectAgent | undefined {
  if (!user.isAIAgent) return undefined
  if (!isPersonalAgent(user)) return { shared: true }
  const ownerId = personalAgentOwnerId(user)
  // With neither field nobody can say whose it is, and core lets nobody add it.
  return ownerId ? { ownerId } : {}
}

/** `agent` on a member row's user. Only a personal agent has it. */
export interface MemberAgent {
  kind: AgentKind
  /** Null when nobody can say whose it is. */
  owner: { id: string; name: string | null } | null
  isMine: boolean
}

export type DescribedMember<U> = Omit<U, 'isAIAgent'> & { isAIAgent: boolean; agent?: MemberAgent }

/** These users as a project's member rows send them: each says whether it is an agent, and whose. */
export async function describeMembers<U extends { id: string; isAIAgent?: boolean | null }>(
  users: readonly U[],
  viewerId: string,
): Promise<Array<DescribedMember<U>>> {
  const ids = [...new Set(users.filter(user => user.isAIAgent).map(user => user.id))]
  const rows = ids.length === 0 ? [] : await prisma.user.findMany({ where: { id: { in: ids } }, select: PERSONAL_AGENT_SELECT })
  const agents = new Map<string, MemberAgent>(rows.filter(isPersonalAgent).map(agent => {
    const ownerId = personalAgentOwnerId(agent)
    return [agent.id, {
      kind: personalAgentKind(agent),
      owner: ownerId ? { id: ownerId, name: agent.agentOwner?.name ?? null } : null,
      isMine: ownerId === viewerId,
    }]
  }))
  return users.map(user => {
    const agent = agents.get(user.id)
    return { ...user, isAIAgent: !!user.isAIAgent, ...(agent ? { agent } : {}) }
  })
}
