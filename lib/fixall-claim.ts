import { AGENT_MAILBOXES, agentEmail } from "@/lib/brand/agent-emails"
import { IS_ASTRID_IDENTITY } from "@/lib/brand/config"
import { harnessAgentMailboxes } from "@/lib/ai/harness-agents"
import { DOING_STATUS_ROLE, READY_STATUS_ROLE } from "@/lib/task-status"
import { parseAgentResumeContext, type AgentResumeContext } from '@/lib/agent-handback'
import { handoffIn, handoffMarker, type Handoff } from '@/lib/handoff-markers'
import { parseClaimOrigin } from '@/lib/agent-claim-origin'
import { claimLeaseExpiry } from '@/lib/agent-task-claim'
import {
  mergeApprovalRequestComment,
  mergeCardHandover,
  mergeCardOnlyOthersApproved,
  onlyMergeApprovalSince,
  type CloudHandoffComment,
  type CloudHandoffTask,
} from '@/lib/merge-approval'

/**
 * The Copilot cloud identity — the DEFAULT claimant, not the only one.
 *
 * Still exported under this name because app/api/coding-agent/github-trigger
 * gates on it: that endpoint dispatches the Copilot cloud workflow, so a task it
 * accepts must be assigned to Copilot specifically. A claim from another harness
 * is a different thing and must not open that door.
 */
export const FIXALL_CLAIM_AGENT_EMAIL = agentEmail(AGENT_MAILBOXES.copilot)

/**
 * Which harnesses may hold a /fixall claim — an ALLOWLIST, like the board ids
 * below, and for the same reason: a claim decides which account ends up owning
 * the task, so an arbitrary mailbox must never reach the user lookup.
 *
 * Exactly the three harnesses docs/FIXALL_WORKFLOW.md names as running the loop.
 * A server-side AI provider is not here: those are dispatched work, they do not
 * poll a queue and claim from it.
 */
export const FIXALL_CLAIM_MAILBOXES: readonly string[] = [
  AGENT_MAILBOXES.copilot,
  AGENT_MAILBOXES.claude,
  // Every local harness polls the queue and claims from it (AWTD-937).
  ...harnessAgentMailboxes(),
]

export type FixallClaimMailbox = string

/**
 * Copilot when unstated.
 *
 * .github/workflows/fixall.yml sends no `agent` and is deployed independently of
 * this API, so the absence of the field has to keep meaning exactly what it
 * meant before it existed.
 */
export const DEFAULT_FIXALL_CLAIM_MAILBOX: FixallClaimMailbox = AGENT_MAILBOXES.copilot

/** The identity a claim assigns, built from the brand rather than a literal. */
export function fixallClaimAgentEmail(mailbox: FixallClaimMailbox): string {
  return agentEmail(mailbox)
}
/**
 * The only boards an atomic /fixall claim may target — a SECURITY allowlist,
 * not a convenience list. Anything not here cannot be claimed by an agent.
 *
 * Configurable via FIXALL_CLAIM_BOARD_IDS (comma-separated) so a fork points at
 * its own boards rather than inheriting production ids it does not have
 * (task bc27c00a). The fallback is deliberately the current boards rather than
 * empty: this is the allowlist the running loop depends on, and failing closed
 * on an env var that has to be present at DEPLOY time — the exact trap
 * ASTRID.md warns about — would silently stop every agent claiming work.
 *
 * That fallback is Astrid's own boards, so it applies only while the deployment
 * presents Astrid's identity (IS_ASTRID_IDENTITY). A partner left unconfigured
 * gets an empty allowlist rather than ids that exist only in Astrid's
 * database: nothing is claimable until it names its own boards (ADEV-103).
 */
function resolveBoardIds(): readonly string[] {
  // The standing work list (ADEV-638) is claimable wherever the boards are.
  const standing = process.env.ASTRID_STANDING_LIST_ID?.trim()
  const ids = resolveConfiguredBoardIds()
  return standing && !ids.includes(standing) ? [...ids, standing] : ids
}

function resolveConfiguredBoardIds(): readonly string[] {
  const configured = process.env.FIXALL_CLAIM_BOARD_IDS?.trim()
  if (configured) {
    return configured.split(",").map((id) => id.trim()).filter(Boolean)
  }
  return IS_ASTRID_IDENTITY ? DEFAULT_FIXALL_CLAIM_BOARD_IDS : []
}

/**
 * Astrid's own web, iOS, Windows, Android and Astrid Code to-do boards. A board missing here does not
 * fail loudly: its claims 409 exactly like a lost race, and the loop skips them
 * without comment (AWTD-1008).
 */
const DEFAULT_FIXALL_CLAIM_BOARD_IDS = [
  "a623f322-4c3c-49b5-8a94-d2d9f00c82ba",
  "aa41c1a3-bd63-4c6d-9b87-42c6e0aafa36",
  "abb4f961-55ee-499e-9c51-d4a2e31ee439",
  // Astrid Android To-do (AATD-22).
  "85eef4ce-3d4d-4072-9ca7-bd631ca815b1",
  // Astrid Code To-do — the Code-OSS fork and astrid-vscode, worked by the iOS
  // machine's Claude loop (ADEV-113).
  "5975ee1d-dc76-44b8-b09d-75bd97c7e30b",
] as const

export const FIXALL_CLAIM_BOARD_IDS: readonly string[] = resolveBoardIds()
/**
 * `recheck` and `review` were Waiting-lane claims for the client-side sweep's
 * RECHECK/REVIEW items. The server's settle job owns Waiting now (astrid-core
 * waiting rules), so nothing produces them and they are refused.
 */
export const FIXALL_CLAIM_ACTIONS = ["ready", "resume", "pause"] as const

export type FixallClaimAction = typeof FIXALL_CLAIM_ACTIONS[number]

export interface NativeCopilotDispatch {
  repository: string
  issueNumber: number
}

export function nativeCopilotClaimMarker(listId: string, taskId: string, dispatch: NativeCopilotDispatch): string {
  return `NATIVE-COPILOT-CLAIM: ${JSON.stringify({ listId, taskId, ...dispatch })}`
}

export interface FixallClaimRequest {
  /** Optional for legacy callers; new launchers pin the exact selected board. */
  listId?: string
  taskVersion?: string
  nativeDispatch?: NativeCopilotDispatch
  resume?: AgentResumeContext
  action: FixallClaimAction
  commentWatermark: string | null
  /** The harness claiming the task. Copilot when the caller does not say. */
  agent: FixallClaimMailbox
  /**
   * Take the claim with a lease (ADEV-449), as `POST /claim` does: the holder renews it with a
   * heartbeat, and the server returns the task to Ready if the run dies. Absent, the claim has
   * no lease and only the repo-local stale-Doing sweep releases it.
   */
  lease?: boolean
  /**
   * Where the claim comes from (ADEV-676): the device ("cloud", "second-mac") and the session on
   * it ("run 4775… · slot 2", "pid 811"), plus the session's run page. Posted as one comment
   * by the claiming agent (services/agent-claim-origin.service.ts); never a gate.
   */
  device?: string
  session?: string
  sessionUrl?: string
}

export function parseFixallClaimRequest(body: unknown): FixallClaimRequest {
  if (!body || typeof body !== "object") throw new Error("Claim body must be an object")
  const candidate = body as Record<string, unknown>
  if (
    typeof candidate.action !== "string" ||
    !FIXALL_CLAIM_ACTIONS.includes(candidate.action as FixallClaimAction)
  ) {
    throw new Error("Claim action must be ready, resume, or pause")
  }

  const action = candidate.action as FixallClaimAction
  const agent = parseClaimMailbox(candidate.agent)
  const listId = candidate.listId
  if (listId !== undefined && (typeof listId !== 'string' || !FIXALL_CLAIM_BOARD_IDS.includes(listId))) {
    throw new Error('Claim listId must be an allowed board')
  }
  const scope = typeof listId === 'string' ? { listId } : {}
  if (candidate.lease !== undefined && typeof candidate.lease !== 'boolean') {
    throw new Error('Claim lease must be a boolean')
  }
  // A pause ends a run; there is nothing to lease.
  const leased = candidate.lease === true && action !== 'pause' ? { lease: true } : {}
  // Labels, not a gate: a bad one is dropped, never a reason to refuse the claim.
  const labelled = action === 'pause' ? {} : parseClaimOrigin(candidate)
  let nativeDispatch: NativeCopilotDispatch | undefined
  if (candidate.nativeDispatch !== undefined) {
    const dispatch = candidate.nativeDispatch as Partial<NativeCopilotDispatch> | null
    if (action !== 'ready' || agent !== 'copilot' || !listId || !dispatch ||
        typeof dispatch.repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(dispatch.repository) ||
        typeof dispatch.issueNumber !== 'number' || !Number.isSafeInteger(dispatch.issueNumber) || dispatch.issueNumber < 1) {
      throw new Error('Native dispatch requires a Copilot Ready claim, explicit board, repository and positive issue number')
    }
    nativeDispatch = { repository: dispatch.repository, issueNumber: dispatch.issueNumber }
  }
  const commentWatermark = candidate.commentWatermark
  if (action === 'pause') {
    if (!listId || typeof candidate.taskVersion !== 'string' || !Number.isFinite(Date.parse(candidate.taskVersion))) {
      throw new Error('Pause requires an explicit board and ISO taskVersion')
    }
    if (typeof commentWatermark !== 'string' || !Number.isFinite(Date.parse(commentWatermark))) {
      throw new Error('Pause requires an ISO comment watermark')
    }
    return { action, agent, commentWatermark, taskVersion: candidate.taskVersion, ...scope }
  }
  if (action === 'resume') {
    const resume = parseAgentResumeContext(candidate.resume)
    if (commentWatermark !== resume.commentWatermark) throw new Error('Resume watermark must match context')
    if (!FIXALL_CLAIM_BOARD_IDS.includes(resume.listId)) throw new Error('Resume board is not allowed')
    if (listId !== undefined && listId !== resume.listId) throw new Error('Claim board must match resume board')
    return { action, agent, commentWatermark: resume.commentWatermark, resume, ...scope, ...leased, ...labelled }
  }
  if (commentWatermark !== undefined && commentWatermark !== null) {
    throw new Error("Ready claims must not include a comment watermark")
  }
  return { action, commentWatermark: null, agent, ...scope, ...leased, ...labelled, ...(nativeDispatch ? { nativeDispatch } : {}) }
}

export function buildAtomicFixallClaimWhere(input: {
  taskId: string
  agentId: string
  claim: FixallClaimRequest
  now: Date
}) {
  const { taskId, agentId, claim, now } = input
  if (claim.action === 'pause') {
    if (!claim.taskVersion || !claim.commentWatermark || !claim.listId) throw new Error('Pause metadata is required')
    return {
      id: taskId, completed: false, assigneeId: agentId, statusRole: DOING_STATUS_ROLE,
      updatedAt: new Date(claim.taskVersion),
      lists: { some: { id: { in: [claim.listId] } } },
      comments: { none: { updatedAt: { gt: new Date(claim.commentWatermark) } } },
    }
  }
  if (claim.action !== 'ready') throw new Error('Resume claims are revalidated by the claim service')
  return {
    id: taskId,
    completed: false,
    lists: { some: { id: { in: claim.listId ? [claim.listId] : [...FIXALL_CLAIM_BOARD_IDS] } } },
    OR: [{ assigneeId: null }, { assigneeId: agentId }],
    statusRole: READY_STATUS_ROLE,
    // isDueToStart treats a missing date as due now.
    AND: [{ OR: [{ dueDateTime: null }, { dueDateTime: { lte: now } }] }],
  }
}

function parseClaimMailbox(value: unknown): FixallClaimMailbox {
  if (value === undefined || value === null) return DEFAULT_FIXALL_CLAIM_MAILBOX
  if (
    typeof value !== "string" ||
    !FIXALL_CLAIM_MAILBOXES.includes(value as FixallClaimMailbox)
  ) {
    throw new Error(
      `Claim agent must be a /fixall harness: ${FIXALL_CLAIM_MAILBOXES.join(", ")}`,
    )
  }
  return value as FixallClaimMailbox
}

/**
 * What the claiming UPDATE writes — and the reason a claim is EXCLUSIVE.
 *
 * The where clause above requires `statusRole: ready`; this moves the task to
 * `doing`. Because a claim is one `UPDATE ... WHERE`, two concurrent claims
 * cannot both match: whichever commits first flips the status out from under the
 * predicate, and the second matches zero rows and is reported as a conflict.
 *
 * Before this, the update wrote only `assigneeId` while the where accepted
 * `assigneeId: null OR assigneeId: agentId` — so a second worker running as the
 * same agent matched on the second arm and was ALSO told it had claimed the task.
 * That is how two Claude Code sessions came to work AWTD-865 at the same time on
 * 2026-09-09. It went unnoticed in CI because .github/workflows/fixall.yml has a
 * `concurrency:` group; a local loop has nothing equivalent.
 *
 * A `resume` claim moves a handed-back task Inbox → Doing (R4: a handback sits
 * in the Inbox, assigned to the person, never in Waiting). A `pause` takes the
 * agent's own Doing task to the Inbox, still assigned to the agent: it needs a
 * person to look, and Waiting holds only tasks waiting on a date or a task.
 *
 * NOTE for whoever merges AWTD-871 (a queue that does not require a Ready
 * column): tasks with `statusRole: null` are queueable there, and this where
 * clause would not match them. Widen it to `{ in: [READY_STATUS_ROLE, null] }`
 * at the same time, or those claims silently conflict on every attempt.
 */
export function buildFixallClaimData(input: {
  agentId: string
  claim: FixallClaimRequest
  now?: Date
}): {
  assigneeId: string
  statusRole: string | null
  claimLeaseExpiresAt?: Date
  claimHeartbeatAt?: Date
  claimHolderId?: string
} {
  const { agentId, claim } = input
  if (claim.action === 'pause') return { assigneeId: agentId, statusRole: null }
  const base = { assigneeId: agentId, statusRole: DOING_STATUS_ROLE }
  if (!claim.lease) return base
  // The same three fields POST /claim writes (ADEV-449), so heartbeat and the lease sweep
  // treat both routes' claims alike.
  const now = input.now ?? new Date()
  return { ...base, claimLeaseExpiresAt: claimLeaseExpiry(now), claimHeartbeatAt: now, claimHolderId: agentId }
}

/**
 * The handoff a task is already waiting on, when its NEWEST comment is the one that says
 * so (`AWAITING-DEPLOY: <sha>`, or `AWAITING-MERGE: <repo>#<n> <sha>` for a core or
 * sibling-repo task, ADEV-1555); otherwise null.
 *
 * A Ready claim on such a task is a second fix of finished work. AWTD-1432 was
 * fixed in #601 and handed off, came back to Ready with no comment saying why,
 * and the next run fixed it again in #603. Whatever moves a card, the claim is
 * the one gate every harness passes, so the check lives here.
 *
 * Only the newest comment counts. Anyone who wants the work redone says so on
 * the task, and that comment is newer than the marker.
 *
 * One exception, when `task` is given: an owner's "1 — Land it" on the agent's merge card asks for
 * the work to land, not to be redone (ADEV-1389), so the marker before them still stands.
 */
export function pendingHandoff(
  comments: CloudHandoffComment[],
  task?: CloudHandoffTask,
): Handoff | null {
  const newestFirst = [...comments].sort((a, b) =>
    new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime())
  if (!newestFirst.length) return null
  const newest = handoffIn(newestFirst[0])
  if (newest || !task) return newest
  const marked = newestFirst.find(comment => handoffIn(comment))
  return marked && onlyMergeApprovalSince({ task, comments, since: marked.createdAt ?? new Date(0) })
    ? handoffIn(marked)
    : null
}

/** Finished work whose merge card only somebody other than the board's owner has approved. */
export interface HandoffForOwner {
  handoff: Handoff
  card: { prNumber: number; headSha: string }
  ownerId: string
}

/**
 * ADEV-1716: the handoff a claim must leave alone because a member who does not own the board
 * tapped "1 — Land it" on its card, and the owner who still has to answer; otherwise null.
 */
export function handoffAwaitingOwner(
  comments: CloudHandoffComment[],
  lists: CloudHandoffTask['lists'],
): HandoffForOwner | null {
  const ownerId = mergeCardHandover({ lists })?.assigneeId
  const marked = [...comments]
    .sort((a, b) => new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime())
    .find(comment => handoffIn(comment))
  const handoff = marked && handoffIn(marked)
  if (!ownerId || !handoff) return null
  const card = mergeCardOnlyOthersApproved({
    task: { assignee: { id: ownerId }, lists }, comments, since: marked.createdAt ?? new Date(0),
  })
  return card && { handoff, card, ownerId }
}

/**
 * The note that gives such a task back to the owner. It asks again, because anybody's answer makes
 * a card inert in the apps (lib/decision-thread.ts), and repeats the marker so it stays the newest.
 * Without a handoff that still stands it repeats none, so a voided one is not revived (ADEV-1717).
 */
export function ownerMustApproveComment({ handoff, card }: Pick<HandoffForOwner, 'card'> & { handoff?: Handoff | null }): string {
  return [
    mergeApprovalRequestComment({
      ...card,
      why: 'The "Land it" above didn\'t count, because only the board\'s owner can approve this merge. ' +
        (handoff ? 'The finished work stands and nothing needs redoing. ' : '') +
        'This card is for the owner, and it replaces the one above.',
    }),
    ...(handoff ? ['', handoffMarker(handoff)] : []),
  ].join('\n')
}

/**
 * The first words of the note a Ready claim leaves when the task carries an older
 * `AWAITING-DEPLOY:` or `AWAITING-MERGE:` handoff that somebody asked to have redone. It is
 * the new attempt's boundary: a handoff older than it no longer counts as finished work,
 * so the release does not skip the retry if it dies (scripts/lib/doing-release.ts)
 * and the deploy or merge check does not complete it on the old commit.
 */
export const REDO_CLAIM_MARKER = '🔁 Claimed again to redo it'

export function redoClaimComment(previousSha: string): string {
  return `${REDO_CLAIM_MARKER}: the earlier handoff (${previousSha.slice(0, 12)}) no longer counts as finished work.`
}

/**
 * The note a refused claim leaves. It repeats the marker so it stays the newest one.
 * Finished work awaiting its deploy or merge belongs in Doing (R6), so that is where it goes back.
 */
export function handedOffParkComment(handoff: Handoff): string {
  const [waitsFor, next] = handoff.kind === 'merge'
    ? [`${handoff.repo}#${handoff.number} to merge`, 'The ship workflow moves it to Testing once that PR is merged.']
    : ['its deploy', 'The runner completes it once production serves the commit.']
  return [
    `This task came back to Ready, but its fix is already handed off and waiting for ${waitsFor}, ` +
      `so the claim was refused and the task is back in Doing. ${next} ` +
      'To have it redone, say so in a comment and move it to Ready.',
    '',
    handoffMarker(handoff),
  ].join('\n')
}

/** A task comment as the PR-event check reads it: the webhook's PR events carry `remoteNodeId`. */
export interface PullRequestEventComment {
  remoteNodeId?: string | null
  content?: string | null
  createdAt?: string | Date | null
  /** Who wrote it; `null` for the webhook's own event comments. */
  author?: { isAIAgent?: boolean | null } | null
}

const PR_EVENT = /^astrid:pr:([^:]+):(opened|reopened|merged|closed)(?::|$)/

/**
 * The pull request that already carries this task, when one is still open and no person has
 * commented since it opened; otherwise null (ADEV-480).
 *
 * A second agent claiming the task would build the same fix again: #1018/#1020 and #1015/#1016
 * on 2026-11-26, ADEV-468 on 2026-11-29. The GitHub webhook records each PR's opened, reopened,
 * merged and closed events on the task (lib/github/webhooks/pull-requests.ts), so the claim can
 * read whether one is open. A person's comment after it opened — "redo this", say — lets the
 * claim through, the same rule pendingHandoff keeps.
 */
export function openPullRequestCarryingTask(
  comments: readonly PullRequestEventComment[],
): { number: number | null } | null {
  const open = openPullRequestOn(comments)
  return open && !open.personSince ? { number: open.number } : null
}

/**
 * True when the task's events show an open pull request and a person has commented since it
 * opened. claim-next-fixall-task.ts lifts its open-PR skip on this, so it and the claim
 * route follow one rule (ADEV-1408).
 */
export function personAnsweredSinceOpenPullRequest(comments: readonly PullRequestEventComment[]): boolean {
  return openPullRequestOn(comments)?.personSince === true
}

/** The newest pull request the task's events show as open, and whether a person commented after it. */
function openPullRequestOn(
  comments: readonly PullRequestEventComment[],
): { number: number | null; personSince: boolean } | null {
  const at =(c: PullRequestEventComment) => new Date(c.createdAt ?? 0).getTime()
  const latest = new Map<string, { event: string; at: number; number: number | null }>()
  for (const comment of comments) {
    const match = PR_EVENT.exec(comment.remoteNodeId ?? '')
    if (!match) continue
    const [, node, event] = match
    const seen = latest.get(node)
    if (!seen || at(comment) >= seen.at) {
      const number = /#(\d+)/.exec(comment.content ?? '')?.[1]
      latest.set(node, { event, at: at(comment), number: number ? Number(number) : seen?.number ?? null })
    }
  }
  const open = [...latest.values()]
    .filter(pr => pr.event === 'opened' || pr.event === 'reopened')
    .sort((a, b) => b.at - a.at)[0]
  if (!open) return null
  const personSince = comments.some(c => c.author && !c.author.isAIAgent && at(c) > open.at)
  return { number: open.number, personSince }
}

/** The note a claim refused over an open pull request leaves (ADEV-480). */
export function openPullRequestParkComment(number: number | null): string {
  const pr = number ? `#${number}` : 'a pull request'
  return (
    `This task came back to Ready, but ${pr} is still open and already carries its fix, so the ` +
    'claim was refused and the task is back in Doing for the landing sweep to review. ' +
    'To have it built again, close that PR or say so in a comment, then move it to Ready.'
  )
}
