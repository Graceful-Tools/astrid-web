/**
 * Saying what core answered about a personal agent, in the reader's language (ADEV-1381).
 *
 * Core gives a key (`agents.personal.only_owner`) and its arguments; the words are its strings, in
 * the `personalAgents` block of each locale. Types only from the server files: this runs in browsers.
 */
import type { PickerAgent } from '@/lib/custom-agents/agent-picker'

type Translate = (key: string, values?: Record<string, string>) => string
type Phrase = { key?: string; owner?: string | null; agent?: string }

function say(t: Translate, { key, owner, agent }: Phrase): string | null {
  if (!key) return null
  return t(`personalAgents.${key.replace(/^agents\.personal\./, '')}`, {
    ...(owner ? { owner } : {}),
    ...(agent ? { agent } : {}),
  })
}

/** "Jon's Claude", or the name its owner chose. Null when core gave neither. */
export function agentLabel(t: Translate, agent: Pick<PickerAgent, 'name'>): string | null {
  return agent.name.chosen ?? say(t, agent.name)
}

/** Whose it is, for an agent whose chosen name does not say: "Jon's agent". */
export function agentOwnerLine(t: Translate, agent: Pick<PickerAgent, 'name' | 'owner'>): string | null {
  if (!agent.name.chosen || !agent.owner?.name) return null
  return say(t, { key: 'name_custom', owner: agent.owner.name })
}

/** Why the reader cannot give it work. Null when they can. */
export function agentRefusalText(t: Translate, agent: Pick<PickerAgent, 'canAssign' | 'reason'>): string | null {
  if (agent.canAssign) return null
  return say(t, agent.reason ?? { key: 'only_owner_no_name' })
}
