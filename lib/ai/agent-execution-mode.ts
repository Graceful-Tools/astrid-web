/**
 * Who actually runs an agent: this server, or the user's own harness.
 *
 * Astrid has always had exactly one answer — the server calls the provider API on
 * the user's key the moment a task is assigned or commented on. That answer costs
 * the user metered API tokens for work their Claude Code / Codex / Copilot
 * subscription already covers, and it fails in a way nothing on the board explains:
 * when the key runs dry every trigger returns a 400, the workflow retries, and the
 * task collects a hundred identical failures instead of getting done.
 *
 * `polling` mode is the other answer. Astrid does not call any provider. The task
 * simply sits in the agent's queue (Ready + assigned to that agent) and the user's
 * own harness picks it up on its own loop — `/loop 30m /fixall` in Claude Code, a
 * cron'd `codex exec`, a scheduled GitHub Actions job. Same agent in the same list,
 * same comments, same assignment handshake. Only the runtime moves.
 *
 * The mode is per user AND per agent, because both halves vary: one person runs
 * Claude locally and lets Gemini answer from the server, and the same agent
 * identity is shared by users who have a harness and users who only have a phone.
 *
 * Stored in `User.mcpSettings.agentModes`, keyed by MAILBOX (`claude`, `codex`,
 * `copilot`, …) rather than by provider service, because `codex` has no service
 * and the user is choosing per agent-in-the-list, not per API vendor.
 */

import { prisma } from '@/lib/prisma'
import {
  AGENT_MAILBOXES,
  LOCAL_HARNESS_AGENT_MAILBOXES,
  agentMailboxFromEmail,
} from '@/lib/brand/agent-emails'
import { harnessAgentMailboxes } from '@/lib/ai/harness-agents'
import { MCPSettingsSchema, parseUserAIConfig } from '@/lib/ai/user-config-schemas'
import { createLogger } from '@/lib/logger'
import { agentExecutionModeHonorOffEnabled } from '@/lib/env'

const log = createLogger('ai.agent-execution-mode')

/**
 * `api`     — this server calls the provider on the user's key.
 * `polling` — the user's harness reads the queue; the server dispatches nothing.
 * `webhook` — the user's self-hosted server (astrid-sdk) is pushed the work.
 *             At dispatch time it behaves like `api` — the notifiers already
 *             try the user's webhook first. The mode exists so the UI can show
 *             webhook setup for exactly the agents the user runs that way.
 * `off`     — the agent is not in use: hidden from pickers, and the server
 *             dispatches nothing for it. Unlike `polling`, nothing is coming
 *             to collect the work either — assignment to an off agent is
 *             possible only for tasks assigned before it was turned off.
 *
 * Dispatch suppression is `polling` OR `off`; `api` and `webhook` dispatch.
 */
export const AGENT_EXECUTION_MODES = ['api', 'polling', 'webhook', 'off'] as const
export type AgentExecutionMode = (typeof AGENT_EXECUTION_MODES)[number]

export function isAgentExecutionMode(value: unknown): value is AgentExecutionMode {
  return typeof value === 'string' && (AGENT_EXECUTION_MODES as readonly string[]).includes(value)
}

/** Only API mode uses Astrid's built-in workflow and its canned status comments. */
export function shouldPostServerWorkflowComments(mode: AgentExecutionMode): boolean {
  return mode === 'api'
}

/**
 * Agents with no server-side executor at all. Mode is not a choice for these —
 * `codex@` exists precisely because the Codex CLI runs on the user's machine, and
 * routing its tasks through the OpenAI workflow would have the cloud agent eat
 * work the local harness was handed.
 */
const FORCED_POLLING_MAILBOXES: readonly string[] = LOCAL_HARNESS_AGENT_MAILBOXES

/**
 * The coding agents — the ones whose work a local harness can actually do, and
 * therefore the ones that default to polling.
 *
 * The assistant identity (`astrid@`) is deliberately absent: it answers in chat,
 * on a phone, for people who have no harness and never will. Defaulting *that* to
 * polling would produce an assistant that silently never replies.
 */
const CODING_AGENT_MAILBOXES: readonly string[] = [
  AGENT_MAILBOXES.claude,
  AGENT_MAILBOXES.copilot,
  AGENT_MAILBOXES.openai,
  AGENT_MAILBOXES.gemini,
  // Every local harness is a coding agent by construction (AWTD-937).
  ...harnessAgentMailboxes(),
]

/** Which provider key backs a mailbox, for the "they already chose API" default. */
const MAILBOX_CREDENTIAL_KEYS: Record<string, string> = {
  [AGENT_MAILBOXES.claude]: 'claude',
  [AGENT_MAILBOXES.openai]: 'openai',
  [AGENT_MAILBOXES.gemini]: 'gemini',
  [AGENT_MAILBOXES.copilot]: 'copilot',
  [AGENT_MAILBOXES.muse]: 'muse',
}

export interface AgentExecutionModeInput {
  /** Agent mailbox (`claude`), or null for an address that is not an agent. */
  mailbox: string | null
  /** `User.mcpSettings.agentModes` for the user who owns the run. */
  storedModes?: Record<string, unknown> | null
  /** Does that user have a provider key saved for this agent's service? */
  hasStoredCredential?: boolean
}

/**
 * Resolve the mode without touching the database, so the rules are testable and
 * the API route, the dispatch gate and the settings UI cannot drift apart.
 *
 * Order matters:
 *  1. No server executor exists  -> polling, and only a stored `off` overrides
 *     it: nothing can make the server run an agent it has no executor for, but
 *     the user can still say they are not using it (task 42349da6).
 *  2. The user said              -> what the user said.
 *  3. A coding agent with a key  -> api. Saving a key IS choosing API mode, and a
 *     working setup must not change under someone because a default moved.
 *  4. A coding agent without one -> polling. Nothing is burned, nothing 400s, and
 *     the task waits visibly in the queue instead of failing invisibly.
 *  5. Anything else              -> api.
 */
export function resolveAgentExecutionMode({
  mailbox,
  storedModes,
  hasStoredCredential = false,
}: AgentExecutionModeInput): AgentExecutionMode {
  if (!mailbox) return 'api'

  const stored = storedModes?.[mailbox]

  if (FORCED_POLLING_MAILBOXES.includes(mailbox)) {
    // The lock says no SERVER EXECUTOR exists, which rules out `api` and
    // `webhook`. It does not say the user must keep the agent — `off` is the
    // one stored value that still means something here, so it is honored
    // rather than overwritten (task 42349da6).
    return stored === 'off' ? 'off' : 'polling'
  }

  if (isAgentExecutionMode(stored)) return stored

  if (CODING_AGENT_MAILBOXES.includes(mailbox)) {
    return hasStoredCredential ? 'api' : 'polling'
  }

  return 'api'
}

/**
 * Can this mailbox be SET to this mode?
 *
 * Split out of setAgentExecutionMode (task 42349da6) because the settings UI
 * needs the same answer before it renders a button. It used to be implicit and
 * far blunter: a locked mailbox rejected every mode, so the AI Agents page —
 * whose Muse row writes the `muse` mailbox directly — had three controls that
 * could only ever 400.
 *
 * A locked agent has no server executor, so it cannot run `api` or `webhook`.
 * It can be `polling` (what it already is) or `off` (not in use), because
 * wanting the agent at all is a separate question from who runs it.
 */
export function isModeSettableFor(mailbox: string, mode: AgentExecutionMode): boolean {
  if (!isModeLockedToPolling(mailbox)) return true
  return mode === 'polling' || mode === 'off'
}

/**
 * Does this mailbox lack a server-side executor?
 *
 * Such an agent can only be `polling` or `off` — see isModeSettableFor. The
 * name predates `off` existing; it is about the absence of a server runtime,
 * not about the agent being unconditionally on.
 */
export function isModeLockedToPolling(mailbox: string | null): boolean {
  return !!mailbox && FORCED_POLLING_MAILBOXES.includes(mailbox)
}

/** Every agent a user can put in polling mode, in the order the settings UI lists them. */
export function pollableMailboxes(): readonly string[] {
  return CODING_AGENT_MAILBOXES
}

interface StoredAgentSettings {
  modes: Record<string, unknown>
  credentialedServices: Set<string>
}

/** `throw`: a failed read is the caller's to handle, not "nothing saved" (ADEV-1478). */
interface ReadOptions { onReadError?: 'throw' }

async function readAgentSettings(userId: string | null | undefined, options: ReadOptions = {}): Promise<StoredAgentSettings> {
  const empty: StoredAgentSettings = { modes: {}, credentialedServices: new Set() }
  if (!userId) return empty

  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { mcpSettings: true },
    })
    if (!user) return empty

    const settings = parseUserAIConfig(user.mcpSettings, MCPSettingsSchema, 'agent-execution-mode')
    const apiKeys = settings.apiKeys ?? {}
    const credentialedServices = new Set(
      Object.entries(apiKeys)
        .filter(([, info]) => !!info && typeof info === 'object' && 'encrypted' in info)
        .map(([service]) => service)
    )
    return { modes: (settings.agentModes ?? {}) as Record<string, unknown>, credentialedServices }
  } catch (err) {
    if (options.onReadError === 'throw') throw err
    // A settings read that fails must not decide the mode by accident. Falling
    // through to the defaults keeps a database blip from silently firing paid API
    // calls for someone who had turned them off.
    log.warn({ err, userId }, 'could not read agent modes; using defaults')
    return empty
  }
}

/**
 * The mode a given user's agent runs in, resolved against their saved settings.
 *
 * A polling-only mailbox (`codex`) used to short-circuit to `polling` before the
 * settings were read, so a stored Off was saved, shown in the settings screen,
 * and then ignored by every caller here (AWTD-1554 finding 13). With
 * ASTRID_AGENT_EXECUTION_MODE_HONOR_OFF on, the settings are read and the
 * resolver's own rule applies: polling, unless the user stored `off`
 * (AWTD-1563). With it off, nothing is read and the answer is `polling`.
 */
export async function getAgentExecutionMode(
  userId: string | null | undefined,
  agentEmailAddress: string | null | undefined
): Promise<AgentExecutionMode> {
  const mailbox = agentMailboxFromEmail(agentEmailAddress)
  if (!mailbox) return 'api'
  // The value stored for the assistant is who answers MESSAGES (getMessagesMode).
  // Her tasks and comments have no other runtime, so they stay with the server.
  if (mailbox === AGENT_MAILBOXES.astrid) return 'api'
  if (isModeLockedToPolling(mailbox) && (!userId || !agentExecutionModeHonorOffEnabled())) return 'polling'

  const { modes, credentialedServices } = await readAgentSettings(userId)
  const credentialKey = MAILBOX_CREDENTIAL_KEYS[mailbox]
  return resolveAgentExecutionMode({
    mailbox,
    storedModes: modes,
    hasStoredCredential: !!credentialKey && credentialedServices.has(credentialKey),
  })
}

/**
 * Should the server keep its hands off this agent's task?
 *
 * The one question every dispatch site asks. `userId` is whoever owns the run —
 * the list's `aiAgentConfiguredBy`, else the task creator, else the list owner —
 * and an unknown owner still gets the safe answer for `codex@`.
 */
export async function isPollingOnlyAgent(
  agentEmailAddress: string | null | undefined,
  userId: string | null | undefined
): Promise<boolean> {
  const mode = await getAgentExecutionMode(userId, agentEmailAddress)
  // `off` suppresses dispatch for the same reason polling does — the server
  // must not run this agent. The difference (nothing collects the queue
  // either) matters to pickers, not to dispatch.
  return mode === 'polling' || mode === 'off'
}

/**
 * Should this agent appear in pickers and the available-agents lists?
 *
 * Offered = what can WORK for this user, not what the server can bill:
 *  - `polling` and `webhook` need no provider key — the user's own harness or
 *    server is the runtime, so they are offered as configured.
 *  - `api` is offered only with a valid key; keyless api-mode would list an
 *    agent whose every dispatch 400s.
 *  - `off` means exactly that — hidden even when a key is still saved, because
 *    the key surviving is what makes turning it back on one click.
 * (Task 9dbe0b17.)
 */
export function isAgentOffered(mode: AgentExecutionMode, hasKey: boolean): boolean {
  if (mode === 'off') return false
  if (mode === 'polling' || mode === 'webhook') return true
  return hasKey
}

/** Every pollable agent's mode for one user, for the settings screen. */
export async function getAgentExecutionModes(
  userId: string,
  options: ReadOptions = {}
): Promise<Record<string, AgentExecutionMode>> {
  return resolveModes(await readAgentSettings(userId, options))
}

/** Every pollable agent's mode for somebody who has saved nothing. */
export function defaultAgentExecutionModes(): Record<string, AgentExecutionMode> {
  return resolveModes({ modes: {}, credentialedServices: new Set() })
}

function resolveModes({ modes, credentialedServices }: StoredAgentSettings): Record<string, AgentExecutionMode> {
  const resolved: Record<string, AgentExecutionMode> = {}

  for (const mailbox of CODING_AGENT_MAILBOXES) {
    const credentialKey = MAILBOX_CREDENTIAL_KEYS[mailbox]
    resolved[mailbox] = resolveAgentExecutionMode({
      mailbox,
      storedModes: modes,
      hasStoredCredential: !!credentialKey && credentialedServices.has(credentialKey),
    })
  }

  return resolved
}

/**
 * Persist one agent's mode.
 *
 * Read-modify-write on the same blob the API keys live in, so a save here cannot
 * drop a credential — which is what makes turning an agent off reversible.
 *
 * Rejects a mode the resolver would ignore rather than storing it: a stored
 * `api` for `codex@` would read, forever after, as a preference someone set and
 * Astrid disobeyed. That is a question about the MODE, not the mailbox — see
 * isModeSettableFor. Rejecting the whole mailbox was too broad, and left the
 * settings UI with buttons that could only 400 (task 42349da6).
 */
export async function setAgentExecutionMode(
  userId: string,
  mailbox: string,
  mode: AgentExecutionMode
): Promise<Record<string, AgentExecutionMode>> {
  if (!CODING_AGENT_MAILBOXES.includes(mailbox)) {
    throw new Error(`Unknown agent "${mailbox}".`)
  }
  if (!isModeSettableFor(mailbox, mode)) {
    throw new Error(`${mailbox} runs in your own harness; it has no API mode.`)
  }

  await writeAgentMode(userId, mailbox, mode)
  return getAgentExecutionModes(userId)
}

/** Who answers Messages: this server, or the person's own computer (ADEV-1284). */
export type MessagesMode = Extract<AgentExecutionMode, 'api' | 'polling'>

export function isMessagesMode(value: unknown): value is MessagesMode {
  return value === 'api' || value === 'polling'
}

/** The stored Messages choice. Anything but an explicit `polling` is `api`, so nobody's setup changes. */
export async function getMessagesMode(userId: string): Promise<MessagesMode> {
  const { modes } = await readAgentSettings(userId)
  return modes[AGENT_MAILBOXES.astrid] === 'polling' ? 'polling' : 'api'
}

export async function setMessagesMode(userId: string, mode: MessagesMode): Promise<void> {
  await writeAgentMode(userId, AGENT_MAILBOXES.astrid, mode)
}

async function writeAgentMode(userId: string, mailbox: string, mode: AgentExecutionMode): Promise<void> {
  // The whole blob is rewritten, so two overlapping saves would each start from the
  // same read and the later write would drop the earlier one (ADEV-1225). The row
  // lock makes the second save read what the first wrote.
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { mcpSettings: true },
    })
    const settings = parseUserAIConfig(user?.mcpSettings, MCPSettingsSchema, 'agent-execution-mode')
    const agentModes = { ...(settings.agentModes ?? {}), [mailbox]: mode }

    await tx.user.update({
      where: { id: userId },
      data: { mcpSettings: JSON.stringify({ ...settings, agentModes }) },
    })
  })
}

/**
 * Saving a webhook server for an agent makes that agent webhook-run (ADEV-1224).
 *
 * A `polling` agent is not dispatched to, so a server saved for it would
 * receive nothing. Move exactly those from `polling` to `webhook`. An agent on
 * `api` or `off` is the user's own choice and stays as it is; an agent with no
 * server executor cannot be `webhook` at all.
 *
 * Resolved, not just stored: a coding agent with no stored mode and no key is
 * `polling` by default, and that default is the case that gets nothing.
 */
export async function moveAgentsToWebhookMode(
  userId: string,
  mailboxes: readonly string[]
): Promise<string[]> {
  const candidates = mailboxes.filter(
    mailbox => CODING_AGENT_MAILBOXES.includes(mailbox) && isModeSettableFor(mailbox, 'webhook')
  )
  if (candidates.length === 0) return []

  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`
    const user = await tx.user.findUnique({ where: { id: userId }, select: { mcpSettings: true } })
    const settings = parseUserAIConfig(user?.mcpSettings, MCPSettingsSchema, 'agent-execution-mode')
    const storedModes = (settings.agentModes ?? {}) as Record<string, unknown>
    const apiKeys = (settings.apiKeys ?? {}) as Record<string, unknown>

    const moved = candidates.filter(mailbox => {
      const credentialKey = MAILBOX_CREDENTIAL_KEYS[mailbox]
      const info = credentialKey ? apiKeys[credentialKey] : undefined
      const hasStoredCredential = !!info && typeof info === 'object' && 'encrypted' in info
      return resolveAgentExecutionMode({ mailbox, storedModes, hasStoredCredential }) === 'polling'
    })
    if (moved.length === 0) return []

    const agentModes = { ...storedModes, ...Object.fromEntries(moved.map(m => [m, 'webhook'])) }
    await tx.user.update({
      where: { id: userId },
      data: { mcpSettings: JSON.stringify({ ...settings, agentModes }) },
    })
    return moved
  })
}

export interface AgentRunOwnerCandidates {
  /** The list's configured agent owner, when a list configured one. */
  aiAgentConfiguredBy?: string | null
  /** Who filed the task. */
  creatorId?: string | null
  /** Who owns the list it sits on. */
  listOwnerId?: string | null
}

/** Why a particular user is paying for this run. Rides on the dispatch. */
export type AgentRunBillingSource =
  | 'list-configured-by'
  | 'list-owner'
  | 'task-creator'
  | 'none'

export interface AgentRunBilling {
  userId: string | null
  source: AgentRunBillingSource
}

/** Trim so a whitespace-only column cannot become a user id. */
function presentId(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

/**
 * Whose settings govern a server-side agent run, and who pays for it.
 *
 * **The creator is not consulted for a task that sits on a list** (task
 * 0672b69b). It used to come first, and that was the vulnerability: editing a
 * task needs only `requireTaskAccess`, which every list member passes, so a
 * member could rewrite a victim-created task into an attacker-chosen prompt,
 * assign an agent, and have the run execute on the victim's Claude Code Remote
 * server and bill the victim's API key.
 *
 * The order is therefore:
 *
 *   1. `aiAgentConfiguredBy` — the user who opted this list into agents, and so
 *      the one party who consented to pay for runs on it. Jon's decision,
 *      2026-09-08.
 *   2. the list owner — the list exists because they made it.
 *   3. the task creator, and ONLY when the task is on no list at all, where
 *      they are the only person who can see it and the only person exposed.
 *
 * Mode and billing read this one answer, so an agent cannot run on Jon's key
 * while obeying Ann's mode setting.
 */
export function resolveAgentRunBilling({
  aiAgentConfiguredBy,
  creatorId,
  listOwnerId,
}: AgentRunOwnerCandidates): AgentRunBilling {
  const configuredBy = presentId(aiAgentConfiguredBy)
  if (configuredBy) return { userId: configuredBy, source: 'list-configured-by' }

  const owner = presentId(listOwnerId)
  if (owner) return { userId: owner, source: 'list-owner' }

  const creator = presentId(creatorId)
  if (creator) return { userId: creator, source: 'task-creator' }

  return { userId: null, source: 'none' }
}

/** {@link resolveAgentRunBilling} without the reason. */
export function resolveAgentRunOwnerId(candidates: AgentRunOwnerCandidates): string | null {
  return resolveAgentRunBilling(candidates).userId
}
