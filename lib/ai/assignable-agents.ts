/**
 * Which agent identities a given user can actually be offered.
 *
 * Both user-search routes (/api/users/search and /api/v1/users/search) used to carry
 * their own copy of this: a hardcoded five-address list, plus a five-way
 * `hasValidApiKey` fan-out that pushed a hardcoded address per service. That meant
 * three things had to be edited in lockstep to add or remove an agent, and the enabled
 * set could not be configuration. Task 97208a72.
 */

import { prisma } from '@/lib/prisma'
import { hasValidApiKey } from '@/lib/api-key-cache'
import { AGENT_MAILBOXES, agentEmail, LOCAL_HARNESS_AGENT_MAILBOXES } from '@/lib/brand/agent-emails'
import { ENABLED_AGENT_MAILBOXES, getAgentConfig } from '@/lib/ai/agent-config'
import { getAgentExecutionModes } from '@/lib/ai/agent-execution-mode'
import { BRAND } from '@/lib/brand/config'
import { askAgentNotConnected } from '@/lib/core-rules/agent-connections'
import { loadCoreRules } from '@/lib/core-rules/wasm'
import { listConnections } from '@/lib/connections/list-connections'
import { loadAgentLastWorkedAt } from '@/services/agent-presence.service'
import { assigneeIdsOf } from '@/lib/task-assignees'
import { AgentConnectionUnknownError } from '@/lib/ai/agent-connection-unknown'
import { createLogger } from '@/lib/logger'

const log = createLogger('ai.assignable-agents')

/**
 * Every assignable agent address this deployment supports.
 *
 * Excludes the default assistant, which is surfaced through its own path rather than
 * through agent search. Per-user OpenClaw workers ({name}.oc@) are matched separately
 * by suffix, since their local parts are not known ahead of time.
 */
export function getAssignableAgentEmails(): string[] {
  return [
    ...ENABLED_AGENT_MAILBOXES
    .filter((mailbox) => mailbox !== 'astrid')
    .map((mailbox) => agentEmail(mailbox)),
    ...LOCAL_HARNESS_AGENT_MAILBOXES.map(agentEmail),
  ]
}

/** The agents Astrid can run on a provider key, with the service that key is for. */
function keyedAgentCandidates() {
  // Not the generic Custom Agent: a Custom Agent is one the user registered
  // (listMyCustomAgentUsers), and a gateway key left over from before registration
  // offered an agent that agent settings does not show (ADEV-1190).
  return ENABLED_AGENT_MAILBOXES
    .filter((mailbox) => mailbox !== 'astrid' && mailbox !== AGENT_MAILBOXES.openclaw)
    .map((mailbox) => ({ email: agentEmail(mailbox), service: getAgentConfig(agentEmail(mailbox))?.service }))
}

/**
 * The subset of the above the user holds a valid API key for.
 *
 * Key lookups run concurrently, matching the `Promise.all` fan-out this replaces.
 */
export async function getKeyedAgentEmails(userId: string): Promise<string[]> {
  const keyed = await Promise.all(
    keyedAgentCandidates().map(async ({ email, service }) =>
      // Key off the agent's configured service, not its mailbox — they happen to
      // match for today's built-ins, but the registry is the authority.
      service && (await hasValidApiKey(userId, service)) ? email : null
    )
  )

  return [
    ...keyed.filter((email): email is string => email !== null),
    ...LOCAL_HARNESS_AGENT_MAILBOXES.map(agentEmail),
  ]
}

/**
 * The subset a user can actually hand work to: keyed agents PLUS every agent
 * whose resolved execution mode is `polling` or `webhook`.
 *
 * `getKeyedAgentEmails` was the whole answer when the server ran every agent —
 * no key, no runtime, nothing to offer. Polling mode broke that equivalence:
 * a keyless claude@ is a perfectly working agent whose runtime is the user's
 * own Claude Code loop, and hiding it from the assignee picker made the new
 * workflow's step two ("assign it a task") impossible. The picker should offer
 * what can WORK, not what the server can bill.
 */
export async function getOfferableAgentEmails(userId: string): Promise<string[]> {
  const [keyed, modes] = await Promise.all([
    getKeyedAgentEmails(userId),
    getAgentExecutionModes(userId),
  ])

  // polling and webhook both mean "a runtime the user provides" — the user's
  // harness reads the queue, or their own server is pushed the work. Neither
  // needs a provider key to be a working agent (task 9dbe0b17).
  const selfRun = Object.entries(modes)
    .filter(([, mode]) => mode === 'polling' || mode === 'webhook')
    .map(([mailbox]) => agentEmail(mailbox))

  const offered = new Set([...keyed, ...selfRun])

  // "Don't use" means exactly that: an off agent is out of every picker, even
  // when a key for its provider is still saved. The key survives so turning
  // the agent back on needs no re-setup; hiding is the whole feature.
  for (const [mailbox, mode] of Object.entries(modes)) {
    if (mode === 'off') offered.delete(agentEmail(mailbox))
  }

  // Codex and OpenAI are ONE option in the product with two identities under
  // it, and the user's chosen mode picks which one is real: server-run work is
  // openai@ (it has the executor), harness work is codex@ (it has the queue).
  // Offering both would put two names for the same agent in every picker.
  if (modes.openai === 'off') {
    // One option, so off silences both identities.
    offered.delete(agentEmail('openai'))
    offered.delete(agentEmail('codex'))
  } else if (modes.openai === 'polling') {
    offered.delete(agentEmail('openai'))
  } else {
    offered.delete(agentEmail('codex'))
  }

  return [...offered]
}

/**
 * The agents this user turned Off (ADEV-1184). An Off agent is out of every picker; only
 * an agent the user runs or has a key for but that has no connection yet is shown as
 * "Connect to use".
 */
export async function getOffAgentEmails(userId: string): Promise<string[]> {
  const modes = await getAgentExecutionModes(userId)
  const off = Object.entries(modes).filter(([, mode]) => mode === 'off').map(([mailbox]) => agentEmail(mailbox))
  // Codex and OpenAI are one option: off silences both identities.
  if (modes.openai === 'off') off.push(agentEmail('codex'))
  return off
}

/** The local part of an address on the brand's agent domain, lowercased; null for any other address. */
function agentMailboxOf(email: string): string | null {
  const at = email.lastIndexOf('@')
  if (at <= 0 || email.slice(at + 1).toLowerCase() !== BRAND.agentEmailDomain.toLowerCase()) return null
  return email.slice(0, at).toLowerCase()
}

/**
 * The agents this user has that cannot work: no connection (ADEV-414, ADEV-437).
 *
 * An agent is a mailbox plus one connection, so one that is Off, or that Astrid
 * is meant to run but has no provider key for, or that the user runs but no
 * connection has worked as, is only a name. Pickers show it as "Connect to use"
 * instead of dropping it, and the assign API refuses it. The identity of the
 * Codex/OpenAI pair that the chosen mode does not use is not an option at all,
 * so it is left out rather than called not connected.
 *
 * The rule is astrid-core's `agentNotConnected` (ADEV-441), the same one the
 * settings row's Connected comes from; this gathers what it reads. Throws when
 * the vendored core cannot answer: the server does not start without it (list
 * permissions, instrumentation.ts), and a guess here would let work be assigned
 * to an agent that never picks it up, or refuse one that would.
 *
 * A read that FAILED is not evidence of no connection (ADEV-1478). The rule is then asked twice:
 * with what was read, and as if every failed read had been good for the agent. Not connected
 * either way is `notConnected`; not connected only for want of the read is `unknown`.
 */
async function checkAgentConnections(userId: string): Promise<AgentConnectionCheck> {
  const [modes, keys] = await Promise.all([
    readOrLog(userId, 'agent modes', getAgentExecutionModes(userId, { onReadError: 'throw' })),
    Promise.all(keyedAgentCandidates().map(async ({ email, service }) => ({
      mailbox: agentMailboxOf(email),
      keyed: !!service && await readOrLog(userId, `${service} key`, hasValidApiKey(userId, service, { onReadError: 'throw' })),
    }))),
  ])
  if (!modes) return { notConnected: [], unknown: getAssignableAgentEmails() }

  // The connections and work evidence matter only for an agent the user runs (ADEV-437).
  const polling = Object.values(modes).some((mode) => mode === 'polling')
  const [connections, lastWorkedAt] = polling
    ? await Promise.all([
        readOrLog(userId, 'connections', listConnections(userId)),
        readOrLog(userId, 'agent work evidence', loadAgentLastWorkedAt(userId)),
      ])
    : [[], {}]

  const harness = new Set(LOCAL_HARNESS_AGENT_MAILBOXES.map((mailbox) => mailbox.toLowerCase()))
  const mailboxesKeyed = (counts: (keyed: boolean | undefined) => boolean) => keys
    .filter(({ keyed }) => counts(keyed))
    .map(({ mailbox }) => mailbox)
    .filter((m): m is string => m !== null && !harness.has(m))
  const activeActsAs = (connections ?? [])
    .filter((connection) => connection.status === 'active' && connection.actsAs)
    .map((connection) => agentMailboxOf(connection.actsAs!))
    .filter((m): m is string => m !== null)
  const workedByMailbox: Record<string, string> = {}
  for (const [email, at] of Object.entries(lastWorkedAt ?? {})) {
    const mailbox = agentMailboxOf(email)
    if (mailbox && (!workedByMailbox[mailbox] || at > workedByMailbox[mailbox])) workedByMailbox[mailbox] = at
  }

  const ask = (evidence: { keyed: string[]; activeActsAs: string[] }): string[] => {
    const answer = askAgentNotConnected(loadCoreRules()?.runJson ?? null, {
      modes,
      harness: [...harness],
      lastWorkedAt: workedByMailbox,
      now: new Date().toISOString(),
      ...evidence,
    })
    if (!answer) throw new Error('astrid-core could not answer agentNotConnected')
    return answer.map((mailbox) => agentEmail(mailbox))
  }

  const asRead = ask({ keyed: mailboxesKeyed((keyed) => keyed === true), activeActsAs })
  const evidenceUnread = !connections || !lastWorkedAt
  if (!evidenceUnread && keys.every(({ keyed }) => keyed !== undefined)) {
    rememberNotConnected(userId, asRead)
    return { notConnected: asRead, unknown: [] }
  }

  const atBest = new Set(ask({
    keyed: mailboxesKeyed((keyed) => keyed !== false),
    activeActsAs: evidenceUnread ? Object.keys(modes) : activeActsAs,
  }))
  return {
    notConnected: asRead.filter((email) => atBest.has(email)),
    unknown: asRead.filter((email) => !atBest.has(email)),
  }
}

interface AgentConnectionCheck {
  notConnected: string[]
  /** A read failed, and without it nobody can say. */
  unknown: string[]
}

/** The read's answer, or undefined when it failed: logged, so production says which read and why. */
async function readOrLog<T>(userId: string, what: string, read: Promise<T>): Promise<T | undefined> {
  try {
    return await read
  } catch (err) {
    log.error({ err, userId, read: what }, 'could not read whether agents are connected')
    return undefined
  }
}

/** Each user's last answer read in full, by this server instance; the oldest go first past the cap. */
const lastNotConnected = new Map<string, ReadonlySet<string>>()
const LAST_NOT_CONNECTED_MAX = 1000

function rememberNotConnected(userId: string, emails: readonly string[]): void {
  lastNotConnected.delete(userId)
  lastNotConnected.set(userId, new Set(emails))
  if (lastNotConnected.size > LAST_NOT_CONNECTED_MAX) lastNotConnected.delete(lastNotConnected.keys().next().value!)
}

/**
 * The agents to SHOW as not connected ("Connect to use"). One that could not be checked keeps its
 * last known state, and with none known it is not called disconnected (ADEV-1478): the assign API
 * still decides, through {@link findNotConnectedAgentAssignees}.
 */
export async function getNotConnectedAgentEmails(userId: string): Promise<string[]> {
  const { notConnected, unknown } = await checkAgentConnections(userId)
  return [...notConnected, ...unknown.filter((email) => lastNotConnected.get(userId)?.has(email))]
}

/**
 * Open tasks still assigned to an agent that has no connection, by agent email
 * (ADEV-419). A revoked connection leaves its tasks assigned, never silently
 * unassigned; this is what lets the task and the agent row say so. Scoped to
 * tasks the user created or that sit in a list they own.
 */
export async function countTasksAssignedToNotConnectedAgents(userId: string): Promise<Record<string, number>> {
  const notConnected = await getNotConnectedAgentEmails(userId)
  if (notConnected.length === 0) return {}
  const agents = await prisma.user.findMany({
    where: { email: { in: notConnected }, isAIAgent: true },
    select: { id: true, email: true },
  })
  if (agents.length === 0) return {}
  const ids = agents.map((agent) => agent.id)
  const tasks = await prisma.task.findMany({
    where: {
      completed: false,
      OR: [{ assigneeId: { in: ids } }, { assigneeIds: { hasSome: ids } }],
      AND: [{ OR: [{ creatorId: userId }, { lists: { some: { ownerId: userId } } }] }],
    },
    select: { assigneeId: true, assigneeIds: true },
  })
  const emailById = new Map(agents.map((agent) => [agent.id, agent.email]))
  const counts: Record<string, number> = {}
  for (const task of tasks) {
    for (const id of new Set(assigneeIdsOf(task))) {
      const email = emailById.get(id)
      if (email) counts[email] = (counts[email] ?? 0) + 1
    }
  }
  return counts
}

/**
 * Of these user ids, the agents that have no connection for this user (ADEV-414). Throws
 * {@link AgentConnectionUnknownError} when none is known to be disconnected but one could not be
 * checked (ADEV-1478).
 */
export async function findNotConnectedAgentAssignees(
  userId: string,
  assigneeIds: readonly string[],
): Promise<Array<{ id: string; name: string | null; email: string }>> {
  if (assigneeIds.length === 0) return []
  const agents = await prisma.user.findMany({
    where: { id: { in: [...assigneeIds] }, isAIAgent: true },
    select: { id: true, name: true, email: true },
  })
  if (agents.length === 0) return []
  const { notConnected, unknown } = await checkAgentConnections(userId)
  const refused = agents.filter((agent) => notConnected.includes(agent.email))
  const unchecked = agents.find((agent) => unknown.includes(agent.email))
  if (refused.length === 0 && unchecked) throw new AgentConnectionUnknownError(unchecked)
  return refused
}
