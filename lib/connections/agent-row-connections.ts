/**
 * Which section of Agents & Connections a connection is shown in (ADEV-413), whether an agent row
 * is connected, and the agent rows themselves.
 *
 * Every connection appears exactly once. One that works as an agent is filed on that agent's row;
 * one that works as the user is under "Can access Astrid"; the webhook server (Astrid calls out to
 * it) is under "Astrid can access".
 *
 * The rules are astrid-core's (ADEV-441, `astrid_rules::agent_connections`), shared with every
 * app; this module asks them (lib/core-rules/agent-connections.ts) and keeps no copy. Fixture:
 * packages/astrid-rules/fixtures/agents-connections.json.
 */

import { BRAND } from '@/lib/brand/config'
import {
  agentConnectionsDoor,
  askAgentIdentity,
  askAgentRowStatus,
  askAgentRows,
  askAgentSection,
  type AgentMode,
  type ConnectionSection,
  type CoreAgentRow,
  type RunJson,
} from '@/lib/core-rules/agent-connections'
import type { V1Connection } from '@/lib/api-contracts/v1-ios-shapes'

export type { AgentMode, ConnectionSection }
export type AgentRow = CoreAgentRow

/** The row that holds Custom Agents: each one is its own identity (core `CUSTOM_AGENTS_ROW_KEY`). */
export const CUSTOM_AGENTS_ROW_KEY = 'custom-agents'

let rowsCache: { door: RunJson; rows: readonly AgentRow[] } | null = null

/**
 * The agent rows, in the order the page shows them, from core's `agentRows`. Empty while core
 * cannot answer (the browser door has not loaded, or failed): the app shell holds its skeleton
 * until the door has loaded, so the page does not draw an empty list in practice.
 */
export function agentRows(): readonly AgentRow[] {
  const door = agentConnectionsDoor('agentRows')
  if (!door) return []
  if (rowsCache?.door === door) return rowsCache.rows
  const rows = askAgentRows(door)
  if (!rows) return []
  rowsCache = { door, rows }
  return rows
}

/**
 * The mailbox a row shows and answers as in `mode` (core `agentIdentity`): the Codex row is
 * `codex` when polling and `openai` otherwise. The row's mode mailbox when core cannot answer.
 */
export function agentIdentity(row: Pick<AgentRow, 'key' | 'modeMailbox'>, mode: AgentMode): string {
  return askAgentIdentity(agentConnectionsDoor('agentIdentity'), row.key, mode) ?? row.modeMailbox
}

/**
 * The section a connection is shown in (core `agentSection`). When core cannot answer, the
 * connection is listed under "Can access Astrid", so it still appears exactly once.
 *
 * The page files every connection once per row on each render, so answers are remembered per
 * (kind, actsAs) for as long as the door is the same.
 */
export function sectionForConnection(connection: Pick<V1Connection, 'kind' | 'actsAs'>): ConnectionSection {
  const door = agentConnectionsDoor('agentSection')
  if (!door) return { section: 'access-astrid' }
  if (sectionCache?.door !== door) sectionCache = { door, answers: new Map() }
  const key = `${connection.kind}\u0000${connection.actsAs ?? ''}`
  let answer = sectionCache.answers.get(key)
  if (!answer) {
    answer = askAgentSection(door, {
      connectionKind: connection.kind,
      actsAs: connection.actsAs ?? null,
      agentDomain: BRAND.agentEmailDomain,
    })
    if (!answer) return { section: 'access-astrid' }
    sectionCache.answers.set(key, answer)
  }
  return answer
}

let sectionCache: { door: RunJson; answers: Map<string, ConnectionSection> } | null = null

export interface AgentRowStatus {
  connected: boolean
  /** The catalog key for the row's word: `agents.status.connected` or `agents.status.not_connected`. */
  statusKey: string
  /** Latest use among the connections on the row and its work evidence, ISO; null when never. */
  lastSeen: string | null
}

/**
 * Connected or Not connected for one agent row (core `agentRowStatus`, the one rule of ADEV-437).
 *
 * - Off: not connected, whatever credentials are stored.
 * - Astrid runs it: connected when the provider key (or Copilot sign-in) is in place.
 * - Webhook: connected when the webhook server connection is active.
 * - I run it: connected when a live connection works as this agent, or one of the user's
 *   connections worked as it in the last 14 days.
 *
 * Not connected and never seen when core cannot answer.
 */
export function agentRowStatus(input: {
  mode: AgentMode
  /** Whether Astrid's own credential for this agent is in place (api mode). */
  credentialConfigured: boolean
  /** Connections filed on this row. */
  attached: readonly Pick<V1Connection, 'status' | 'lastUsedAt'>[]
  /** Whether the webhook server connection is active (webhook mode). */
  webhookActive: boolean
  /** Last time a connection of the user worked as this agent, ISO (ADEV-437). */
  lastWorkedAt?: string | null
  now?: Date
}): AgentRowStatus {
  const answer = askAgentRowStatus(agentConnectionsDoor('agentRowStatus'), {
    mode: input.mode,
    credentialConfigured: input.credentialConfigured,
    attached: input.attached.map(connection => ({ status: connection.status, lastUsedAt: connection.lastUsedAt ?? null })),
    webhookActive: input.webhookActive,
    lastWorkedAt: input.lastWorkedAt ?? null,
    now: (input.now ?? new Date()).toISOString(),
  })
  return answer ?? { connected: false, statusKey: 'agents.status.not_connected', lastSeen: null }
}
