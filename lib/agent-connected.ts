/**
 * Whether an agent is connected: the one rule (ADEV-437).
 *
 * Settings rows, the assignee pickers and the assign API all answer through
 * this, so the same agent cannot be "Not connected" in one and assignable in
 * another.
 *
 * An agent the user runs themselves is connected when a live connection is
 * filed on it, or when a connection of theirs has actually worked as it
 * recently. A harness that signs in as the user and names the agent per call
 * (`get_agent_queue { agent: "claude" }`) has no `agentMailbox` on its
 * credential, so the second kind of evidence is the only sign it exists.
 */

/** How recent work must be to count as a live connection. */
export const AGENT_WORKED_WINDOW_MS = 14 * 24 * 60 * 60 * 1000

export type AgentConnectionMode = 'api' | 'polling' | 'webhook' | 'off'

export function workedRecently(lastWorkedAt: string | null, now: Date): boolean {
  if (!lastWorkedAt) return false
  const at = new Date(lastWorkedAt).getTime()
  return Number.isFinite(at) && now.getTime() - at <= AGENT_WORKED_WINDOW_MS
}

export function isAgentConnected(input: {
  mode: AgentConnectionMode
  /** Whether Astrid's own credential for this agent is in place (api mode). */
  credentialConfigured: boolean
  /** A live connection is filed on / tagged with this agent. */
  hasActiveConnection: boolean
  /** Whether the webhook server connection is active (webhook mode). */
  webhookActive: boolean
  /** Last time a connection of the user read this agent's queue or heartbeated a claim, ISO. */
  lastWorkedAt: string | null
  now?: Date
}): boolean {
  if (input.mode === 'off') return false
  if (input.mode === 'api') return input.credentialConfigured
  if (input.mode === 'webhook') return input.webhookActive
  return input.hasActiveConnection || workedRecently(input.lastWorkedAt, input.now ?? new Date())
}
