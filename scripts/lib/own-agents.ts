/**
 * Personal agents ("Jon's Claude") as our own loops see them (ADEV-1403).
 *
 * A loop runs as a harness, `claude`, and used to compare a task's assignee with the shared
 * `claude@`. With Jon's key the server lets that same loop claim a task given to Jon's own Claude,
 * and signs its comments as that agent (ADEV-1378), so the scripts must see it as the harness too.
 *
 * A task's assignee says neither which tool an agent is nor whose. The key's own list does, and it
 * is the right bound: only its owner may run a personal agent, so nobody else's is ever ours. When
 * the list cannot be read only the shared address counts, which holds work rather than landing it.
 */
import { agentEmail, agentMailboxFromEmail } from '@/lib/brand/agent-emails'
import { resolveAgentAuthorId, type AgentAuthorOptions } from './agent-author'
import { scriptApiOrigin } from './script-client'

export interface OwnAgent {
  id: string
  email: string
  /** `claude`, `codex`, …, or `custom`, which is no harness of ours. */
  kind: string
  ownerId: string
}

const same = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a) && a?.trim().toLowerCase() === b?.trim().toLowerCase()

/** The personal agents of whoever owns this key. Empty, with a warning, when they cannot be read. */
export async function readOwnAgents(input: {
  accessToken: string
  warn?: (message: string) => void
  fetchImpl?: typeof fetch
  apiBase?: string
}): Promise<OwnAgent[]> {
  const { accessToken, warn = console.warn, fetchImpl = fetch, apiBase = scriptApiOrigin() } = input
  try {
    const response = await fetchImpl(`${apiBase}/api/v1/custom-agents/agents`, { headers: { 'X-OAuth-Token': accessToken } })
    // A deployment without custom agents has none.
    if (response.status === 404) return []
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const { agents } = (await response.json()) as { agents?: Array<Partial<OwnAgent>> }
    return (agents ?? []).flatMap(({ id, email, kind, ownerId }) =>
      id && email && kind && ownerId ? [{ id, email, kind, ownerId }] : [])
  } catch (error) {
    warn(`⚠️ Could not read this key's personal agents (${(error as Error).message.split('\n')[0]}) — only the shared agents count.`)
    return []
  }
}

/** Our own agent at this address, or null. */
export function ownAgentAt(email: string | null | undefined, own: readonly OwnAgent[]): OwnAgent | null {
  return own.find(agent => same(agent.email, email)) ?? null
}

/** Is `email` the harness whose shared address is `harnessEmail`: that address, or our own agent of its kind? */
export function isHarnessAgent(email: string | null | undefined, harnessEmail: string, own: readonly OwnAgent[] = []): boolean {
  if (same(email, harnessEmail)) return true
  const agent = ownAgentAt(email, own)
  return agent !== null && same(agentEmail(agent.kind), harnessEmail)
}

/** The mailbox a harness goes by for this address: a personal Claude is `claude`, never `openclaw`. */
export function harnessMailbox(email: string | null | undefined, own: readonly OwnAgent[] = []): string | null {
  const agent = ownAgentAt(email, own)
  return agent && agent.kind !== 'custom' ? agent.kind : agentMailboxFromEmail(email)
}

/**
 * May this assignee land `mailbox`'s code from one of `boardIds`? The shared agent may, as before. A
 * personal agent only from a board its own owner owns: being given a task there is not enough.
 */
export function mayLandFrom(input: {
  email: string | null | undefined
  mailbox: string
  lists: ReadonlyArray<{ id: string; ownerId?: string | null }> | undefined
  boardIds: readonly string[]
  own?: readonly OwnAgent[]
}): boolean {
  const boards = (input.lists ?? []).filter(list => input.boardIds.includes(list.id))
  if (!boards.length || !isHarnessAgent(input.email, agentEmail(input.mailbox), input.own)) return false
  const agent = ownAgentAt(input.email, input.own ?? [])
  return agent === null || boards.some(board => board.ownerId === agent.ownerId)
}

/**
 * Who signs a loop's write about work held by the agent at `email`: that agent when it is our own,
 * else the shared one. Null when the address is no agent's; `authorId` is null when the shared agent
 * could not be resolved.
 */
export async function signerFor(
  email: string | null | undefined,
  own: readonly OwnAgent[],
  options: Omit<AgentAuthorOptions, 'mailbox'>,
): Promise<{ authorId: string | null } | null> {
  const agent = ownAgentAt(email, own)
  if (agent) return { authorId: agent.id }
  const mailbox = agentMailboxFromEmail(email)
  return mailbox ? { authorId: await resolveAgentAuthorId({ ...options, mailbox }) } : null
}
