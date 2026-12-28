import { isBrandAgentEmail } from '@/lib/brand/agent-emails'
import type { AuthContext } from '@/lib/api-auth-middleware'
import type { RuntimeBindingDenial } from '@/lib/ai/runtime-binding-resolver'
import { DOING_STATUS_ROLE } from '@/lib/task-status'
import { REDO_CLAIM_MARKER } from '@/lib/fixall-claim'
import { EXPIRED_LEASE_MARKER, leaseExpiryEscalates } from '@/lib/task-attention'
import { parseClaimOrigin } from '@/lib/agent-claim-origin'
import { AGENT_HANDOVER_MARKER } from '@/lib/agent-handover'

export const AGENT_TASK_CLAIM_ACTIONS = ['claim', 'resume', 'release', 'heartbeat'] as const

export type AgentTaskClaimAction = typeof AGENT_TASK_CLAIM_ACTIONS[number]

export interface AgentTaskClaimRequest {
  action: AgentTaskClaimAction
  agentMailbox?: string
  /** Lease length for `claim` and `heartbeat` (AWTD-1688); the default when absent. */
  leaseSeconds?: number
  /** The worker on the mailbox making the request (ADEV-448); see claimWorkerAllows. */
  workerId?: string
  /** Where the claim comes from (ADEV-676): labels for the claim comment, never a gate. */
  device?: string
  session?: string
  sessionUrl?: string
}

/** The worker id (ADEV-448): opaque, e.g. `ios-mac/claude-code/1` or `cloud/claude/slot-2/12345`. */
export const AGENT_CLAIM_WORKER_ID_PATTERN = /^[A-Za-z0-9._:/-]{1,128}$/

/**
 * May this request act on a claim held by `stored` (ADEV-448)? A claim with no worker id
 * is open to any worker of the mailbox, as before; one with a worker id answers only
 * the same worker, so a second device on the mailbox gets `conflict`.
 */
export function claimWorkerAllows(stored: string | null | undefined, requested: string | null | undefined): boolean {
  return !stored || stored === (requested ?? null)
}

/**
 * The claim lease (AWTD-1688). A claim holds the task for this long; the holder
 * renews it with `heartbeat`, and once it passes the waiting-settle cron returns
 * the task to Ready (services/agent-claim-lease.service.ts). Long enough that a
 * heartbeat every few minutes never races it, short enough that a dead run is
 * back in Ready within a quarter of an hour plus one five-minute cron tick.
 */
export const AGENT_CLAIM_LEASE_DEFAULT_SECONDS = 15 * 60
export const AGENT_CLAIM_LEASE_MIN_SECONDS = 60
export const AGENT_CLAIM_LEASE_MAX_SECONDS = 60 * 60

/** When a lease taken or renewed at `now` runs out. */
export function claimLeaseExpiry(now: Date, leaseSeconds = AGENT_CLAIM_LEASE_DEFAULT_SECONDS): Date {
  return new Date(now.getTime() + leaseSeconds * 1000)
}

/** Has this lease run out? No lease never expires. */
export function isClaimLeaseExpired(
  task: { claimLeaseExpiresAt: Date | null },
  now: Date,
): boolean {
  return task.claimLeaseExpiresAt !== null && task.claimLeaseExpiresAt.getTime() <= now.getTime()
}

export interface ExpiredLeaseTask {
  statusRole: string | null
  completed: boolean
  assigneeId: string | null
  assigneeIds: string[]
  claimHolderId: string | null
  /** Any of the task's boards has agentClaimRequired on. */
  enrolled: boolean
  /**
   * The task's newest agent marker is a current AWAITING-DEPLOY / AWAITING-MERGE (ADEV-266):
   * it is finished and stays in Doing, assigned, until the ship workflow lands it.
   */
  awaitingHandoff?: boolean
  /**
   * Lease expiries on this task since a person last stepped in (`leaseExpiriesWithoutProgress`).
   * Absent means "not counted": the task is released as before, never escalated.
   */
  priorExpiries?: number
}

const HANDOFF_LINE = /^\s*awaiting-(?:deploy|merge):\s*\S+/i
/** The iOS loop's handoff, "**Awaiting build:** `<sha>`" (ADEV-479); same shape as AWAITING_BUILD in scripts/lib/doing-release.ts. */
const AWAITING_BUILD_LINE = /\*\*Awaiting build:\*\*\s*`[0-9a-f]{7,40}`/i
/** Does this comment carry a handoff marker line (`AWAITING-DEPLOY:` / `AWAITING-MERGE:`)? ADEV-725: it starts the ship bot. */
export function carriesHandoffMarker(content: string | null | undefined): boolean {
  return (content ?? '').split('\n').some(line => HANDOFF_LINE.test(line))
}

/** Comments that start a new attempt, so an older marker no longer counts (scripts/lib/doing-release.ts). */
const NEW_ATTEMPT_PREFIXES = ['🔁 Released from Doing', '🛠️ Sent back by the ship workflow', '🔌 Released: the run could not start', AGENT_HANDOVER_MARKER]

/**
 * Is the task's newest handoff marker (`AWAITING-DEPLOY: <sha>` or `AWAITING-MERGE: <repo>#<n> <sha>`)
 * still current (ADEV-266)? Newer than any completion, release, rework or redo claim, the same
 * rule `isAwaitingDeploy` / `isAwaitingMerge` apply to the release sweep, kept here so a service
 * need not import from scripts/.
 */
export function hasCurrentHandoffMarker(
  comments: Array<{ content?: string | null; createdAt: Date | string; systemEventType?: string | null }>,
): boolean {
  const at = (comment: { createdAt: Date | string }) => new Date(comment.createdAt).getTime() || 0
  const marker = Math.max(0, ...comments
    .filter(comment => (comment.content ?? '').split('\n').some(line => HANDOFF_LINE.test(line) || AWAITING_BUILD_LINE.test(line)))
    .map(at))
  if (marker === 0) return false
  const superseded = Math.max(0, ...comments.filter(comment =>
    comment.systemEventType === 'COMPLETED' ||
    [...NEW_ATTEMPT_PREFIXES, REDO_CLAIM_MARKER].some(prefix => (comment.content ?? '').startsWith(prefix)),
  ).map(at))
  return marker > superseded
}

/**
 * The SQL form of `hasCurrentHandoffMarker`'s match rules (ADEV-659): a Prisma `where` for the
 * comments it can use, so a caller need not load a whole thread. A superset by design (a substring
 * match), since `hasCurrentHandoffMarker` still decides on what comes back. A function, not a
 * constant, because REDO_CLAIM_MARKER is circular with lib/fixall-claim at import time.
 */
export function handoffMarkerCommentWhere() {
  const insensitive = (text: string) => ({ content: { contains: text, mode: 'insensitive' as const } })
  return {
    OR: [
      insensitive('awaiting-deploy:'),
      insensitive('awaiting-merge:'),
      insensitive('**Awaiting build:**'),
      { systemEventType: 'COMPLETED' },
      ...[...NEW_ATTEMPT_PREFIXES, REDO_CLAIM_MARKER].map(prefix => ({ content: { startsWith: prefix } })),
    ],
  }
}

export type ExpiredLeaseDecision =
  /** The holder still owns it in Doing: back to Ready, with these assignees. */
  | { kind: 'release'; assigneeId: string | null; assigneeIds: string[] }
  /**
   * It has stalled once too often (docs/specs/STUCK_TASK_ESCALATION.md): to the Inbox, for a
   * person. `assigneeIds` is everyone but the holder; the service puts the escalation target first.
   */
  | { kind: 'escalate'; assigneeIds: string[] }
  /** It moved on (done, another lane, another owner): only the lease goes. */
  | { kind: 'clear' }

/**
 * What an expired lease does (AWTD-1688). Only a task its holder still owns in
 * Doing is released, so a person who moved or reassigned it in the meantime is
 * never overridden. On an enrolled board the holder took it from the
 * unassigned pool and is unassigned so any agent can claim it again; elsewhere
 * the assignment stays, as scripts/lib/doing-release.ts keeps it, so the same
 * agent's queue picks it up on its next run.
 */
export function decideExpiredLease(task: ExpiredLeaseTask): ExpiredLeaseDecision {
  const holder = task.claimHolderId
  if (!holder || task.completed || task.statusRole !== DOING_STATUS_ROLE || task.assigneeId !== holder) {
    return { kind: 'clear' }
  }
  if (task.awaitingHandoff) return { kind: 'clear' }
  if (task.priorExpiries !== undefined && leaseExpiryEscalates(task.priorExpiries)) {
    return { kind: 'escalate', assigneeIds: task.assigneeIds.filter(id => id !== holder) }
  }
  if (!task.enrolled) {
    return { kind: 'release', assigneeId: task.assigneeId, assigneeIds: [...task.assigneeIds] }
  }
  const assigneeIds = task.assigneeIds.filter(id => id !== holder)
  return { kind: 'release', assigneeId: assigneeIds[0] ?? null, assigneeIds }
}

/** The note an expiry leaves on the task: why it is back in Ready. */
/** Every expired-lease comment starts with this; claim-next reads it (ADEV-310). Defined in lib/task-attention.ts, which counts them. */
export { EXPIRED_LEASE_MARKER }

export function expiredLeaseComment(lastHeartbeat: Date | null, expiredAt: Date): string {
  const since = lastHeartbeat ? ` since ${lastHeartbeat.toISOString()}` : ''
  return `${EXPIRED_LEASE_MARKER}${since}, and its claim lease expired at ${expiredAt.toISOString()}.`
}

export type AgentTaskClaimOutcome =
  | 'claimed'
  | 'already_yours'
  | 'released'
  /** A `heartbeat` renewed the holder's lease (AWTD-1688). */
  | 'renewed'
  | 'conflict'
  | 'not_ready'
  | 'not_found'
  | 'forbidden'
  /** A bound board refused the claim (AWTD-1669); `binding` says why. */
  | 'binding_denied'

export interface AgentTaskClaimTask {
  id: string
  statusRole: string | null
  completed: boolean
  assigneeId: string | null
  assigneeIds: string[]
  updatedAt: Date
  /** The lease end (AWTD-1688); null when the task carries none. */
  claimLeaseExpiresAt: Date | null
  /** Which worker holds the claim (ADEV-448); null when it carries none. */
  claimWorkerId?: string | null
}

export interface AgentTaskClaimResult {
  outcome: AgentTaskClaimOutcome
  task: AgentTaskClaimTask | null
  /** Only with `binding_denied`: identity and reason, never a credential or payer reference. */
  binding?: Pick<RuntimeBindingDenial, 'reason' | 'bindingId' | 'boardId' | 'message'>
  /** Only with `forbidden` by orchestration policy (ADEV-36): why the board's policy refused this agent. */
  policy?: { reason: string; message: string }
}

export interface AgentTaskClaimPrincipal {
  agentId: string
  agentEmail: string
  agentMailbox: string
}

/**
 * The fields a claim request may carry. `device`, `session` and `sessionUrl` (ADEV-676) say where
 * a claim comes from; they are labels for the claim comment, never a gate.
 */
const AGENT_TASK_CLAIM_FIELDS = new Set(['action', 'agentMailbox', 'leaseSeconds', 'workerId', 'device', 'session', 'sessionUrl'])

export function parseAgentTaskClaimRequest(body: unknown): AgentTaskClaimRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('Claim request must be an object')
  }

  const candidate = body as Record<string, unknown>
  if (Object.keys(candidate).some(key => !AGENT_TASK_CLAIM_FIELDS.has(key))) {
    throw new Error('Claim request contains an unsupported field')
  }
  if (
    typeof candidate.action !== 'string' ||
    !AGENT_TASK_CLAIM_ACTIONS.includes(candidate.action as AgentTaskClaimAction)
  ) {
    throw new Error('Claim action must be claim, resume, release, or heartbeat')
  }
  const leaseSeconds = candidate.leaseSeconds
  if (
    leaseSeconds !== undefined &&
    (typeof leaseSeconds !== 'number' ||
      !Number.isInteger(leaseSeconds) ||
      leaseSeconds < AGENT_CLAIM_LEASE_MIN_SECONDS ||
      leaseSeconds > AGENT_CLAIM_LEASE_MAX_SECONDS ||
      (candidate.action !== 'claim' && candidate.action !== 'heartbeat'))
  ) {
    throw new Error('leaseSeconds must be a whole number of seconds from 60 to 3600, on claim or heartbeat')
  }

  if (
    candidate.agentMailbox !== undefined &&
    (typeof candidate.agentMailbox !== 'string' || !/^[a-z0-9._-]{1,128}$/i.test(candidate.agentMailbox))
  ) {
    throw new Error('Agent mailbox must be a mailbox name')
  }

  if (
    candidate.workerId !== undefined &&
    (typeof candidate.workerId !== 'string' || !AGENT_CLAIM_WORKER_ID_PATTERN.test(candidate.workerId))
  ) {
    throw new Error('workerId must be 1 to 128 characters of letters, digits and . _ - / :')
  }

  return {
    action: candidate.action as AgentTaskClaimAction,
    ...(typeof candidate.workerId === 'string' ? { workerId: candidate.workerId } : {}),
    ...(typeof candidate.agentMailbox === 'string'
      ? { agentMailbox: candidate.agentMailbox }
      : {}),
    ...(typeof leaseSeconds === 'number' ? { leaseSeconds } : {}),
    // Labels, not a gate: a bad one is dropped, never a reason to refuse the claim.
    ...parseClaimOrigin(candidate),
  }
}

/**
 * Does this credential act for a person rather than an agent, so it may name
 * the agent it claims for (AWTD-1688)? Client-credentials tokens and any other
 * token with no agent binding do; a browser session does not, and a credential
 * bound to an agent may only ever act as that agent.
 */
export function claimsOnBehalfOfAgent(
  auth: Pick<AuthContext, 'agentUser' | 'isAIAgent' | 'source'>,
): boolean {
  return !auth.agentUser && !auth.isAIAgent && auth.source !== 'session'
}

/** Resolve the only agent identity this credential may operate as. */
export function resolveAgentTaskClaimPrincipal(
  auth: Pick<AuthContext, 'agentUser' | 'isAIAgent' | 'user'>,
  requestedMailbox?: string,
): AgentTaskClaimPrincipal | null {
  const identity = auth.agentUser ?? (auth.isAIAgent ? auth.user : null)
  if (!identity?.isAIAgent || !isBrandAgentEmail(identity.email)) return null

  const at = identity.email.lastIndexOf('@')
  const agentMailbox = identity.email.slice(0, at)
  if (!agentMailbox || (requestedMailbox && requestedMailbox.toLowerCase() !== agentMailbox.toLowerCase())) {
    return null
  }

  return {
    agentId: identity.id,
    agentEmail: identity.email,
    agentMailbox,
  }
}
