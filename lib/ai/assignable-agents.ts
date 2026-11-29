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
import { agentEmail, LOCAL_HARNESS_AGENT_MAILBOXES } from '@/lib/brand/agent-emails'
import { ENABLED_AGENT_MAILBOXES, getAgentConfig } from '@/lib/ai/agent-config'
import { getAgentExecutionModes } from '@/lib/ai/agent-execution-mode'
import { isAgentConnected } from '@/lib/agent-connected'
import { listConnections } from '@/lib/connections/list-connections'
import { loadAgentLastWorkedAt } from '@/services/agent-presence.service'
import { assigneeIdsOf } from '@/lib/task-assignees'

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

/**
 * The subset of the above the user holds a valid API key for.
 *
 * Key lookups run concurrently, matching the `Promise.all` fan-out this replaces.
 */
export async function getKeyedAgentEmails(userId: string): Promise<string[]> {
  const candidates = ENABLED_AGENT_MAILBOXES
    .filter((mailbox) => mailbox !== 'astrid')
    .map((mailbox) => ({ email: agentEmail(mailbox), service: getAgentConfig(agentEmail(mailbox))?.service }))

  const keyed = await Promise.all(
    candidates.map(async ({ email, service }) =>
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
 * The agents this user has that cannot work: no connection (ADEV-414).
 *
 * An agent is a mailbox plus one connection, so one that is Off, or that Astrid
 * is meant to run but has no provider key for, is only a name. Pickers show it
 * as "Connect to use" instead of dropping it, and the assign API refuses it.
 * The identity of the Codex/OpenAI pair that the chosen mode does not use is
 * not an option at all, so it is left out rather than called not connected.
 */
export async function getNotConnectedAgentEmails(userId: string): Promise<string[]> {
  const [offered, modes] = await Promise.all([
    getOfferableAgentEmails(userId),
    getAgentExecutionModes(userId),
  ])
  const unusedCodexIdentity = modes.openai === 'polling' ? 'openai' : modes.openai === 'off' ? null : 'codex'

  const notConnected = new Set(
    Object.keys(modes)
      .filter((mailbox) => mailbox !== unusedCodexIdentity)
      .map((mailbox) => agentEmail(mailbox))
      .filter((email) => !offered.includes(email))
  )

  // "I run it" is offered by its mode, but Connected needs a connection that
  // has worked as the agent, tagged or seen (ADEV-437). Same rule as the
  // settings row: lib/agent-connected.ts.
  const polling = Object.entries(modes).filter(([, mode]) => mode === 'polling')
  if (polling.length > 0) {
    const [connections, lastWorkedAt] = await Promise.all([
      listConnections(userId).catch(() => []),
      loadAgentLastWorkedAt(userId).catch(() => ({} as Record<string, string>)),
    ])
    const activeActsAs = new Set(
      connections
        .filter((connection) => connection.status === 'active' && connection.actsAs)
        .map((connection) => connection.actsAs!.toLowerCase())
    )
    const now = new Date()
    for (const [mailbox] of polling) {
      // Codex's polling identity is codex@, not the openai@ its mode is stored under.
      const identity = agentEmail(mailbox === 'openai' ? 'codex' : mailbox)
      const emails = [...new Set([identity, agentEmail(mailbox)].map((email) => email.toLowerCase()))]
      const connected = isAgentConnected({
        mode: 'polling',
        credentialConfigured: false,
        webhookActive: false,
        hasActiveConnection: emails.some((email) => activeActsAs.has(email)),
        lastWorkedAt: emails.map((email) => lastWorkedAt[email] ?? null).reduce<string | null>(
          (latest, at) => (at && (!latest || at > latest) ? at : latest),
          null
        ),
        now,
      })
      if (!connected && mailbox !== unusedCodexIdentity) notConnected.add(identity)
    }
  }

  return [...notConnected]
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

/** Of these user ids, the agents that have no connection for this user (ADEV-414). */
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
  const notConnected = new Set(await getNotConnectedAgentEmails(userId))
  return agents.filter((agent) => notConnected.has(agent.email))
}
