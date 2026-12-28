/**
 * What a personal agent's kind, name, icon and address may be (ADEV-1378). The writes are in
 * services/agent-profile.service.ts.
 */
import { randomBytes } from 'node:crypto'
import { AGENT_KINDS, isAgentKind, type AgentKind } from '@/lib/custom-agents/personal-agent'

export const CUSTOM_AGENT_IMAGE = '/images/ai-agents/openclaw.svg'
const MAX_NAME = 80

export const agentKindImage = (kind: AgentKind): string => (kind === 'custom' ? CUSTOM_AGENT_IMAGE : `/api/v1/agent-icon/${kind}`)

/** An address nobody chose, e.g. `claude-3f9a1c72`. The person sees the name, never this. */
export const generatedAgentAddress = (kind: AgentKind): string => `${kind}-${randomBytes(4).toString('hex')}`

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

/** A chosen name: text, or null or blank for the rule's own name. */
export function parseAgentName(value: unknown): Parsed<string | null> {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (typeof value !== 'string') return { ok: false, error: 'name must be text, or null for the usual name' }
  const name = value.replace(/\s+/g, ' ').trim()
  return name.length > MAX_NAME ? { ok: false, error: `name must be ${MAX_NAME} characters or fewer` } : { ok: true, value: name || null }
}

export function parseAgentKind(value: unknown): Parsed<AgentKind> {
  return isAgentKind(value) ? { ok: true, value } : { ok: false, error: `kind must be one of: ${AGENT_KINDS.join(', ')}` }
}
