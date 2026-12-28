/**
 * The Custom Agents a user owns.
 *
 * "Mine" is the owner column, or, for an agent registered before it (ADEV-1378), the registrant in
 * its config text. Those rows get their column filled the first time their owner lists them, so the
 * parse is paid once. One copy of that: the agents list route, the Connections list and the pickers
 * all need exactly it.
 */

import { prisma } from '@/lib/prisma'
import { AIAgentConfigSchema, parseUserAIConfig } from '@/lib/ai/user-config-schemas'
import { PERSONAL_AGENT_SELECT, PERSONAL_AGENT_TYPE, personalAgentOwnerId, type PersonalAgentRow } from '@/lib/custom-agents/personal-agent'
import { createLogger } from '@/lib/logger'

const log = createLogger('custom-agents.list')

export interface CustomAgentUser extends PersonalAgentRow {
  image: string | null
  createdAt: Date | null
  config: ReturnType<typeof parseUserAIConfig<typeof AIAgentConfigSchema>>
}

export async function listMyCustomAgentUsers(userId: string, context = 'custom-agents'): Promise<CustomAgentUser[]> {
  const rows = await prisma.user.findMany({
    where: {
      isAIAgent: true,
      aiAgentType: PERSONAL_AGENT_TYPE,
      OR: [{ agentOwnerId: userId }, { agentOwnerId: null }],
    },
    select: { ...PERSONAL_AGENT_SELECT, image: true, createdAt: true },
  })

  // The query already asked for the type.
  const mine = rows.filter(row => personalAgentOwnerId({ ...row, isAIAgent: true, aiAgentType: PERSONAL_AGENT_TYPE }) === userId)
  await fillOwner(userId, mine.filter(row => !row.agentOwnerId).map(row => row.id))

  return mine.map(row => ({
    ...row,
    config: parseUserAIConfig(row.aiAgentConfig as string | null | undefined, AIAgentConfigSchema, `${context} config`),
  }))
}

/** Best effort: the config still answers, so a failed write changes nothing the caller sees. */
async function fillOwner(userId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  try {
    await prisma.user.updateMany({ where: { id: { in: ids }, agentOwnerId: null }, data: { agentOwnerId: userId } })
  } catch (err) {
    log.warn({ err }, 'Could not fill the owner of an agent registered before the column')
  }
}
