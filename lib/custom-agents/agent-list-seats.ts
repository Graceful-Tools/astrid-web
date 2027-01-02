/**
 * Whose agent is this, and does that person still have a role on the list it sits on (ADEV-1374)?
 *
 * The reads only. services/departed-member-agents.service.ts takes an agent off a list with its
 * owner; this module is what it asks, and what counts the agents left behind before it existed. It
 * stays free of that service's side effects so scripts/count-left-behind-agents.ts can load it.
 */
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { PERSONAL_AGENT_TYPE, personalAgentOwnerId } from '@/lib/custom-agents/personal-agent'
import { hasExplicitListRole, PROJECT_ACCESS_INCLUDE } from '@/lib/list-permissions'

export const CUSTOM_AGENT_WHERE = { isAIAgent: true, aiAgentType: PERSONAL_AGENT_TYPE } as const
/** The agent, and what `personalAgentOwnerId` reads to say whose it is. */
export const AGENT_SEAT_SELECT = {
  id: true, name: true, email: true, isAIAgent: true, aiAgentType: true, aiAgentConfig: true, agentOwnerId: true,
} as const

/** `AGENT_SEAT_SELECT` for a Prisma 8 query, which takes names. */
export const AGENT_SEAT_COLUMNS = [
  'id', 'name', 'email', 'isAIAgent', 'aiAgentType', 'aiAgentConfig', 'agentOwnerId',
] as const satisfies ReadonlyArray<keyof typeof AGENT_SEAT_SELECT>

/** The list as the permission rule and the removal announcement read it. For Prisma 8, `seatList` in lib/prisma8-shapes.ts. */
export const SEAT_LIST_SELECT = {
  id: true, name: true, color: true, ownerId: true, isVirtual: true, listType: true,
  privacy: true, publicListType: true, projectId: true,
  listMembers: { select: { userId: true, role: true } },
  ...PROJECT_ACCESS_INCLUDE,
} satisfies Prisma.TaskListSelect

export type SeatList = Prisma.TaskListGetPayload<{ select: typeof SEAT_LIST_SELECT }>

/** SQL's half of "owned by one of these": the column, or the config text, which the parsed value then settles. */
export const agentsOwnedByWhere = (personIds: string[]): Prisma.UserWhereInput => ({
  ...CUSTOM_AGENT_WHERE,
  OR: [{ agentOwnerId: { in: personIds } }, ...personIds.map(id => ({ aiAgentConfig: { contains: id } }))],
})

/** Does the owner still hold a role on this list? Reading a public list, as anyone can, is not one. */
export const agentOwnerStillOnList = (ownerId: string, list: SeatList): boolean =>
  hasExplicitListRole({ id: ownerId }, list as never)

export interface LeftBehindAgent {
  listId: string
  agentId: string
  ownerExists: boolean
  openTasks: number
}

/** Agents still on a list their owner has no role on. Reads only: a person decides what happens to them. */
export async function findLeftBehindAgents(): Promise<LeftBehindAgent[]> {
  const agents = await prisma.user.findMany({
    where: { ...CUSTOM_AGENT_WHERE, listMemberships: { some: {} } },
    select: { ...AGENT_SEAT_SELECT, listMemberships: { select: { list: { select: SEAT_LIST_SELECT } } } },
  })
  const owned = agents.flatMap(agent => {
    const ownerId = personalAgentOwnerId(agent)
    return ownerId ? [{ agent, ownerId }] : []
  })
  const owners = await prisma.user.findMany({ where: { id: { in: owned.map(({ ownerId }) => ownerId) } }, select: { id: true } })
  const existing = new Set(owners.map(({ id }) => id))

  const found: LeftBehindAgent[] = []
  for (const { agent, ownerId } of owned) {
    for (const { list } of agent.listMemberships) {
      if (agentOwnerStillOnList(ownerId, list)) continue
      found.push({
        listId: list.id,
        agentId: agent.id,
        ownerExists: existing.has(ownerId),
        openTasks: await prisma.task.count({ where: { completed: false, assigneeId: agent.id, lists: { some: { id: list.id } } } }),
      })
    }
  }
  return found
}
