/**
 * Wire types for the agent endpoints the client calls. Each mirrors a server
 * contract in astrid-web; the client adds no fields of its own.
 */

import type { QueueSnapshot } from './verdict.js'

/** `GET /api/v1/agent-queue`. The verdict reads a subset; the rest passes through. */
export interface AgentQueueResponse extends QueueSnapshot {
  /** `polling` or `webhook`/hosted: how the server delivers this agent's work. */
  mode?: string
  truncated?: boolean
  /** Why the server would wake a run; absent on older servers. */
  runnable?: { reasons?: string[]; incomplete?: boolean } | null
  [key: string]: unknown
}

export interface AgentQueueQuery {
  /** Mailbox, e.g. `claude`, or a Custom Agent address. */
  agent: string
  listId?: string
  /** Count unassigned Ready tasks as queued work too (the /fixall rule). */
  includeUnassigned?: boolean
  /** Later boards an idle device may take work from, in order (ADEV-452). Needs `listId`, the home board. */
  spillListIds?: string[]
  /** Offer one approved standing item when every queue is empty (ADEV-638). */
  standing?: boolean
  /** What the device has (`xcode`, `cargo`, ...); a spilled task's declared needs must fit. */
  capabilities?: string[]
}

/** `POST /api/v1/tasks/:id/claim` (docs/AGENT_CLAIM_API.md). */
export type ClaimAction = 'claim' | 'resume' | 'release' | 'heartbeat'

export type ClaimOutcome =
  | 'claimed'
  | 'already_yours'
  | 'released'
  /** A heartbeat renewed the claim lease. */
  | 'renewed'
  | 'conflict'
  | 'not_ready'
  | 'not_found'
  | 'forbidden'
  | 'binding_denied'

export interface ClaimTaskSnapshot {
  id: string
  statusRole: string | null
  completed: boolean
  assigneeId: string | null
  assigneeIds: string[]
  updatedAt: string
  /** When the claim lease runs out unless renewed; absent from servers without leases. */
  claimLeaseExpiresAt?: string | null
  /** The worker holding the claim (ADEV-448); null when it carries none. */
  claimWorkerId?: string | null
}

export interface ClaimRequest {
  action: ClaimAction
  /**
   * Confirms an agent-bound token's mailbox; with client credentials, names
   * the agent to claim for. Sent as its local part.
   */
  agentMailbox?: string
  /** Lease length in seconds (60–3600) for claim and heartbeat; the server's default (900) when absent. */
  leaseSeconds?: number
  /**
   * The worker on the mailbox (ADEV-448), e.g. `ios-mac/claude-code/1`. A claim made with one
   * answers only requests carrying the same one; another worker gets `conflict`.
   */
  workerId?: string
  /**
   * Where the claim comes from (ADEV-676): device, session and the session's run page. Labels the
   * Doing card shows, never a gate. Send them on `claim`; a server older than ADEV-676 refuses them.
   */
  device?: string
  session?: string
  sessionUrl?: string
}

export interface ClaimResult {
  /** HTTP status. */
  status: number
  /**
   * The server's outcome, or `unavailable` when the route is absent (a server
   * older than the claim API, or one that still gates it behind a flag).
   */
  outcome: ClaimOutcome | 'unavailable'
  task: ClaimTaskSnapshot | null
  /**
   * Send the next heartbeat within this many seconds: a person's comment waits for this
   * agent, and their apps show it working only while it renews (ADEV-1311). Absent when
   * nobody waits, and from older servers; a few minutes is then enough.
   */
  renewSeconds?: number
}

/** `POST /api/v1/tasks/:id/handoff` with `toAgent`: hand a held task to another agent on its list. */
export interface HandOffRequest {
  /** The next agent: its id, its address, or the part before the @. */
  toAgent: string
  /** What this agent finished, for the next one. Markdown. */
  finished: string
  /** What the next agent should do. Markdown. */
  next: string
  /** As on a claim: names the agent when the key is a person's. */
  agentMailbox?: string
  /** The worker the claim was made with, when it was made with one. */
  workerId?: string
}

export interface HandOffResult {
  /** `needs_person`: agents had passed the task on too often, so `to` is a person. */
  outcome: 'handed_over' | 'needs_person'
  from: { id: string; name: string | null }
  to: { id: string; name: string | null }
  task: ClaimTaskSnapshot
}

/** `POST /api/v1/tasks/:id/claim-fixall`: Astrid's own allowlisted boards and harnesses. */
export type FixallClaimAction = 'ready' | 'resume' | 'pause'

export interface FixallClaimRequest {
  action: FixallClaimAction
  /** The harness mailbox; the server defaults to copilot when absent. */
  agent?: string
  listId?: string
  /** Required by resume and pause; must be null for a ready claim. */
  commentWatermark?: string | null
  /** Resume context, passed through as the server validates it. */
  resume?: unknown
  /** Take the claim with a lease the holder renews by heartbeat (ADEV-449). */
  lease?: boolean
  /**
   * Where the claim comes from (ADEV-676): this device ("cloud", a host name), the session on it
   * ("run 4775… · slot 2", "pid 811") and the session's run page. Shown on the Doing card; never
   * a gate. `deriveWorkerIdentity()` gives the defaults.
   */
  device?: string
  session?: string
  sessionUrl?: string
}

export interface FixallClaimResult {
  status: number
  claimed: boolean
  /** The server's reason on a refusal: a lost race and a missing agent account are both 409. */
  error?: string
  assigneeEmail?: string
}

export interface AstridTask {
  id: string
  identifier?: string | null
  title: string
  description?: string | null
  statusRole?: string | null
  completed?: boolean
  assigneeId?: string | null
  assigneeIds?: string[]
  listIds?: string[]
  updatedAt?: string
  [key: string]: unknown
}

export interface AstridComment {
  id: string
  content: string
  createdAt?: string
  authorId?: string | null
  [key: string]: unknown
}

/** Signs a write as an agent (AWTD-1620) instead of the OAuth client's owner. */
export interface SignedWrite {
  aiAgentId?: string
}

/** A message waiting for its sender's own computer (ADEV-1284). `content` is untrusted input. */
export interface PendingChatMessage {
  messageId: string
  channelId: string
  listId: string | null
  content: string
  createdAt: string
  agent: { id: string; name: string | null; email: string }
}

export interface ChatCheckIn {
  /** False while the person has "Astrid runs it" chosen for Messages. */
  enabled: boolean
  pending: PendingChatMessage[]
  checkInSeconds: number
  /** Whose messages these are; absent from servers older than ADEV-1364. */
  person?: { name: string | null }
}

export type ChatRequestAction =
  | { action: 'claim'; computerId: string; harness?: string }
  | { action: 'heartbeat' | 'release'; computerId: string; claimToken: string }
  | { action: 'reply'; computerId: string; claimToken: string; content: string }

export type ChatRequestResult = { ok: true; claimToken?: string; renewSeconds?: number } | { ok: false }
