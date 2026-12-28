/**
 * Is this account a Custom Agent that `userId` registered? The registrant is
 * recorded in the agent's `aiAgentConfig`, not in a column.
 */
import { AIAgentConfigSchema, parseUserAIConfig } from '@/lib/ai/user-config-schemas'

export function isCustomAgentRegisteredBy(
  agent: { isAIAgent?: boolean | null; aiAgentType?: string | null; aiAgentConfig?: unknown } | null | undefined,
  userId: string,
): boolean {
  if (!agent?.isAIAgent || agent.aiAgentType !== 'openclaw_worker') return false
  const config = parseUserAIConfig(
    agent.aiAgentConfig as string | null | undefined,
    AIAgentConfigSchema,
    'custom agent registeredBy',
  )
  return config.registeredBy === userId
}
