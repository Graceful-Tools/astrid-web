/**
 * Which section of Agents & Connections a connection is shown in (ADEV-413).
 *
 * Every connection appears exactly once. One that works as an agent is filed
 * on that agent's row; one that works as the user is under "Can access
 * Astrid"; the webhook server (Astrid calls out to it) is under "Astrid can
 * access". The three answers come from this one function, so the page cannot
 * list a connection in two places.
 */

import { BRAND } from '@/lib/brand/config'
import { isAgentConnected } from '@/lib/agent-connected'
import type { V1Connection } from '@/lib/api-contracts/v1-ios-shapes'

/** The row that holds Custom Agents: each one is its own identity. */
export const CUSTOM_AGENTS_ROW_KEY = 'custom-agents'

export interface AgentRowMailboxes {
  key: string
  /** Every mailbox local part this row can author as (the Codex row has two). */
  mailboxes: readonly string[]
}

export type ConnectionSection = { section: 'agent'; rowKey: string } | { section: 'access-astrid' } | { section: 'astrid-accesses' }

/** The local part of an agent address on the brand's agent domain, else null. */
function agentMailboxOf(actsAs: string | null): string | null {
  if (!actsAs) return null
  const at = actsAs.lastIndexOf('@')
  if (at <= 0) return null
  if (actsAs.slice(at + 1).toLowerCase() !== BRAND.agentEmailDomain.toLowerCase()) return null
  return actsAs.slice(0, at).toLowerCase()
}

export function sectionForConnection(
  connection: V1Connection,
  rows: readonly AgentRowMailboxes[]
): ConnectionSection {
  if (connection.kind === 'webhook') return { section: 'astrid-accesses' }
  if (connection.kind === 'customAgent') return { section: 'agent', rowKey: CUSTOM_AGENTS_ROW_KEY }
  const mailbox = agentMailboxOf(connection.actsAs)
  const row = mailbox ? rows.find(candidate => candidate.mailboxes.includes(mailbox)) : undefined
  return row ? { section: 'agent', rowKey: row.key } : { section: 'access-astrid' }
}

export interface AgentRowStatus {
  connected: boolean
  /** Latest use among the connections on the row, ISO; null when none was ever used. */
  lastSeen: string | null
}

/**
 * Connected or Not connected for one agent row.
 *
 * - Off: not connected, whatever credentials are stored.
 * - Astrid runs it: connected when the provider key (or Copilot sign-in) is in place.
 * - I run it: connected when a live connection works as this agent.
 */
export function agentRowStatus(input: {
  mode: 'api' | 'polling' | 'webhook' | 'off'
  /** Whether Astrid's own credential for this agent is in place (api mode). */
  credentialConfigured: boolean
  /** Connections filed on this row. */
  attached: readonly V1Connection[]
  /** Whether the webhook server connection is active (webhook mode). */
  webhookActive: boolean
  /** Last time a connection of the user worked as this agent, ISO (ADEV-437). */
  lastWorkedAt?: string | null
  now?: Date
}): AgentRowStatus {
  const active = input.attached.filter(connection => connection.status === 'active')
  const lastWorkedAt = input.lastWorkedAt ?? null
  const lastSeen = input.attached.reduce<string | null>(
    (latest, connection) => {
      if (!connection.lastUsedAt) return latest
      return !latest || connection.lastUsedAt > latest ? connection.lastUsedAt : latest
    },
    lastWorkedAt
  )

  const connected = isAgentConnected({
    mode: input.mode,
    credentialConfigured: input.credentialConfigured,
    hasActiveConnection: active.length > 0,
    webhookActive: input.webhookActive,
    lastWorkedAt,
    now: input.now,
  })

  return { connected, lastSeen }
}
