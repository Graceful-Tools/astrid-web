/** What a notification calls whoever caused it: the same in a push and in the app's list (ADEV-1695). */
import { spokenAgentName } from '@/lib/astrid-agent/typing-indicator'
import { nameAgents } from '@/lib/custom-agents/agent-names'

interface Actor {
  id: string
  name?: string | null
  email?: string | null
  isAIAgent?: boolean | null
}

/** A shared agent by its spoken name, "Claude"; anyone else as they are. Null without a name. */
export function spokenActorName(actor: Actor | null | undefined): string | null {
  return (actor?.isAIAgent ? spokenAgentName(actor.name) : actor?.name) || null
}

/** One actor as the people on these lists know them: a personal agent is named by them (ADEV-1414). */
export async function actorNameOn(actor: Actor, listIds: readonly string[]): Promise<string | null> {
  const [named] = await nameAgents([actor], listIds)
  return spokenActorName(named)
}
