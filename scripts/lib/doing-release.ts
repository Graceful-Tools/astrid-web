/**
 * Getting a task OUT of Doing when the session that claimed it is gone.
 *
 * A /fixall run moves a task Ready → Doing when it claims it, and every way the
 * workflow ends a task moves it on again — completed, parked in Waiting on a date
 * or a task, or handed back to the Inbox — except finished work awaiting its
 * deploy, which stays in Doing with a current `AWAITING-DEPLOY:` marker (R6) and
 * is skipped here. So any other claimed task still in Doing after its run is a run
 * that died or stopped mid-task — and nothing ever looked at Doing, so it sat there. On
 * 2026-09-28 three did (AWTD-1007, AWTD-1024, AWTD-1025), each with its work
 * saved on a pushed branch, while the queue reported "not in Ready" every tick.
 *
 * Two ways in, one decision:
 *   - `claims`: the runner hands over exactly the tasks its run claimed
 *     (scripts/claim-fixall-task.ts records them). No heuristic needed.
 *   - `stale`: a tick-start backstop for claims no runner is holding — an
 *     interactive session that died, or anything from before this existed.
 *     Decided by idleness, so it is deliberately much longer than the watchdog.
 *
 * Released → back to Ready, KEEPING the agent assignment, with a comment naming
 * any branch that carries the work — in any checkout the board's workflow can touch
 * (AWTD-1510) — so the next run resumes rather than restarts.
 * Released a SECOND time → handed back to the task's human creator, in the Inbox
 * (astrid-core `handBack`, R4 — waiting on a person is not Waiting):
 * docs/FIXALL_WORKFLOW.md says a task that fails twice stops being retried, and a
 * task that never fits a run would otherwise be claimed and killed forever.
 *
 * Lives here rather than in scripts/release-stuck-doing.ts because that script
 * calls main() at import — the same reason sweep-api.ts is separate.
 */

import { DOING_STATUS_ROLE, READY_STATUS_ROLE, WAITING_STATUS_ROLE } from '@/lib/task-status'
import {
  describeSchedule,
  isDueToStart,
  latestCommentWatermark,
  parseBlockedConditions,
  type TimestampedComment,
} from '@/lib/ready-queue-scope'
import { REDO_CLAIM_MARKER } from '@/lib/fixall-claim'
import { AGENT_HANDOVER_MARKER } from '@/lib/agent-handover'
import { latestHandoff, parseAwaitingMerge } from './core-handoff'
import { harnessMailbox, isHarnessAgent, type OwnAgent } from './own-agents'

/** Every release comment starts with this, and counting them is how "twice" is known. */
export const RELEASE_MARKER = '🔁 Released from Doing by the scheduled /fixall loop'

/**
 * The ship workflow sent finished work back because its PR cannot land (ADEV-200,
 * scripts/lib/pr-rework.ts). Like a release, it starts a new attempt: the old
 * AWAITING-DEPLOY marker is no longer current. It is not a release, so it does not
 * count toward "released twice".
 */
export const REWORK_MARKER = '🛠️ Sent back by the ship workflow'

/**
 * A run whose harness never started (ADEV-236: a revoked token, a crash on start). The task
 * goes back to Ready under this marker, which is not RELEASE_MARKER, so it never counts toward
 * the second-release handback: nothing was attempted.
 */
export const START_FAILURE_MARKER = '🔌 Released: the run could not start'

/** Idle time before a Doing claim no runner holds counts as abandoned. */
export const DEFAULT_STALE_DOING_MINUTES = 180

export interface DoingTask {
  id: string
  identifier?: string | null
  title?: string | null
  completed?: boolean | null
  statusRole?: string | null
  updatedAt?: string | null
  creatorId?: string | null
  creator?: { id?: string | null; isAIAgent?: boolean | null } | null
  assignee?: { email?: string | null } | null
  repeating?: string | null
  dueDateTime?: string | null
  isAllDay?: boolean | null
  /** The claim lease (AWTD-1688): who holds it, and until when. Null on a `/claim-fixall` claim. */
  claimHolderId?: string | null
  claimLeaseExpiresAt?: string | null
  /** Who is working it (ADEV-733 `working` on the v1 task); `session` is e.g. "run 123 · slot 2". */
  working?: { session?: string | null } | null
}

export interface ReleaseComment extends TimestampedComment {
  content?: string | null
  systemEventType?: string | null
}

/** The line a session ends its "merged and pushed" comment with (astrid-ios .claude/commands/fixall.md). */
export const AWAITING_BUILD = /\*\*Awaiting build:\*\*\s*`[0-9a-f]{7,40}`/i

export interface DoingReleaseApi {
  setStatus(task: { id: string }, statusRole: string): Promise<void>
  /**
   * One write: the Inbox (no status), assigned to `personId` when there is one —
   * scripts/lib/handback.ts. Null leaves the assignee as it is.
   */
  handBack(task: { id: string }, personId: string | null): Promise<void>
  comment(task: { id: string }, content: string): Promise<unknown>
}

export type ReleaseOutcome =
  | { action: 'skip'; reason: string }
  | { action: 'ready' }
  | { action: 'handback'; to: string | null }

/**
 * Is this task still a live claim of `agentEmail`'s that a release may touch? `ownAgents` are this
 * key's personal agents: one of the same kind is claimed by the same loop (ADEV-1403).
 */
export function isReleasableClaim(task: DoingTask, agentEmail: string, ownAgents: readonly OwnAgent[] = []): boolean {
  if (task.completed) return false
  if ((task.statusRole ?? '').trim().toLowerCase() !== DOING_STATUS_ROLE) return false
  return isHarnessAgent(task.assignee?.email, agentEmail, ownAgents)
}

/**
 * Held under a live claim lease (ADEV-26)? Then a runner is heartbeating it right now, and
 * no release may touch it — not the idle backstop, and not another run's claims file.
 *
 * Local sessions and every cloud worker claim as the same mailbox (`claude`), so the
 * assignee cannot say whose claim a Doing task is; before leases only the 180-minute idle
 * threshold kept the sweep off a live session's task. A lease (AWTD-1688) is the holder
 * saying "still mine" every few minutes, which is the signal the sweep was missing. An
 * expired lease is the lease sweep's to settle (services/agent-claim-lease.service.ts), so
 * it blocks nothing here. An unreadable expiry reads as LIVE, for the same reason an
 * unreadable timestamp reads as active in `isAbandonedClaim`.
 */
export function hasLiveClaimLease(task: Pick<DoingTask, 'claimHolderId' | 'claimLeaseExpiresAt'>, now: Date): boolean {
  if (!(task.claimHolderId ?? '').trim() || !task.claimLeaseExpiresAt) return false
  const expires = new Date(task.claimLeaseExpiresAt).getTime()
  return Number.isNaN(expires) || expires > now.getTime()
}

/**
 * ADEV-1094: the claim this very session took. A cloud worker that died in setup released
 * nothing, because the live lease it found was its own; the task sat in Doing until the lease
 * lapsed. The claim's session ("run <id> · slot <n>") names the worker that took it.
 */
export function isOwnLiveClaim(task: Pick<DoingTask, 'working'>, ownSession: string | null | undefined): boolean {
  const session = (task.working?.session ?? '').trim()
  const own = (ownSession ?? '').trim()
  // Only a cloud run's label is unique across machines; "pid 811" can repeat on another host.
  return !!session && !!own && session === own && /^run \d+/.test(own)
}

/**
 * Whether a release must leave this task alone because someone holds a live lease on it (ADEV-26).
 * A run's end-of-run release ('claims') may still release the lease it holds itself (ADEV-1094);
 * the stale sweep never moves a live lease.
 */
export function keepsLiveClaim(
  task: Pick<DoingTask, 'claimHolderId' | 'claimLeaseExpiresAt' | 'working'>,
  now: Date,
  opts: { mode: 'claims' | 'stale'; ownSession: string | null | undefined },
): boolean {
  if (!hasLiveClaimLease(task, now)) return false
  return !(opts.mode === 'claims' && isOwnLiveClaim(task, opts.ownSession))
}

/**
 * An open Doing task nobody is assigned to (AWTD-1409). A person working a task
 * assigns it to themselves and a claim assigns in the same statement, so this is
 * what `set-task-status.ts Doing` or a killed run leaves behind. The queue never
 * takes Doing, so nothing else would ever move it.
 */
export function isOrphanedDoing(task: DoingTask): boolean {
  if (task.completed) return false
  if ((task.statusRole ?? '').trim().toLowerCase() !== DOING_STATUS_ROLE) return false
  return !(task.assignee?.email ?? '').trim()
}

/**
 * Idle long enough that no session can still be on it?
 *
 * Activity is the later of the task's own update and its newest comment: a
 * session working a task comments on it (strategy, progress), so silence is the
 * signal. An unreadable timestamp reads as ACTIVE — releasing a claim somebody
 * is still working costs a duplicate fix, holding one costs one more tick.
 */
export function isAbandonedClaim(input: {
  updatedAt?: string | null
  comments: TimestampedComment[]
  now: Date
  staleMinutes: number
}): boolean {
  const stamps = [input.updatedAt ?? null, latestCommentWatermark(input.comments)]
    .map(value => (value ? new Date(value).getTime() : NaN))
    .filter(value => !Number.isNaN(value))
  if (stamps.length === 0) return false
  const idleMinutes = (input.now.getTime() - Math.max(...stamps)) / 60_000
  return idleMinutes >= input.staleMinutes
}

/**
 * Finished and waiting for its TestFlight build — which is done, in Doing, on purpose.
 *
 * A task stays in Doing until a build carries its fix, and the pushing session
 * says so with an `**Awaiting build:**` line; astrid-ios scripts/close-built-tasks.mjs
 * completes it from that line. Releasing it instead sent AITD-439 back to Ready ten
 * seconds after it was pushed (2026-09-29), to be redone, then handed back as failed.
 *
 * Only a marker newer than the last completion and the last release counts: an
 * older one is the fix that missed (reopened) or an earlier attempt's.
 */
export function isAwaitingBuild(comments: ReleaseComment[]): boolean {
  return isCurrentMarker(comments, comment => AWAITING_BUILD.test(comment.content ?? ''))
}

/**
 * Finished and waiting for its production deploy — done, in Doing, on purpose (R6).
 *
 * The web counterpart of `isAwaitingBuild`: the session ends its report with
 * `AWAITING-DEPLOY: <sha>` and leaves the task in Doing, and land-and-deploy.ts
 * completes it once production serves that commit. It counts only while it is the
 * LATEST marker (a newer marker comment replaces it wholesale) and is newer than the
 * last completion, release and redo claim — an older one is the fix that missed, or
 * an attempt somebody asked to have redone.
 */
export function isAwaitingDeploy(comments: ReleaseComment[]): boolean {
  const latest = parseBlockedConditions(comments.map(comment => ({
    content: comment.content,
    createdAt: comment.createdAt instanceof Date ? comment.createdAt.toISOString() : comment.createdAt,
  }))).awaitingDeploy
  if (!latest) return false
  return isCurrentMarker(comments, comment => (comment.content ?? '').toLowerCase().split('\n')
    .some(line => line.trim().startsWith('awaiting-deploy:') && line.includes(latest)))
}

/**
 * Finished astrid-core work waiting for its PR to merge (AWTD-1682). Core has no deploy, so
 * the run's report ends `AWAITING-MERGE: <repo>#<n> <sha>` instead, the task stays in Doing,
 * and land-and-deploy.ts completes it once that PR is merged. Current under the same rule as
 * `isAwaitingDeploy`: the newest handoff of either kind, newer than any completion, release
 * or redo claim.
 */
export function isAwaitingMerge(comments: ReleaseComment[]): boolean {
  const current = latestHandoff(comments)
  if (current?.kind !== 'merge') return false
  return isCurrentMarker(comments, comment => parseAwaitingMerge(comment.content)?.sha === current.sha)
}

/** The newest comment matching `isMarker` is newer than the last completion and the last release. */
function isCurrentMarker(comments: ReleaseComment[], isMarker: (comment: ReleaseComment) => boolean): boolean {
  const at = (comment: ReleaseComment) => {
    const time = comment.createdAt ? new Date(comment.createdAt).getTime() : NaN
    return Number.isNaN(time) ? 0 : time
  }
  const newest = (match: (comment: ReleaseComment) => boolean) =>
    Math.max(0, ...comments.filter(match).map(at))
  const marker = newest(isMarker)
  if (marker === 0) return false
  // A completion, a release, a redo claim (lib/fixall-claim.ts) or a rework (ADEV-200) starts a new attempt.
  const superseded = newest(comment => comment.systemEventType === 'COMPLETED' ||
    (comment.content ?? '').startsWith(RELEASE_MARKER) || (comment.content ?? '').startsWith(REDO_CLAIM_MARKER) ||
    (comment.content ?? '').startsWith(REWORK_MARKER) || (comment.content ?? '').startsWith(START_FAILURE_MARKER) ||
    (comment.content ?? '').startsWith(AGENT_HANDOVER_MARKER))
  return marker > superseded
}

/**
 * A recurring task whose occurrence was finished but which was left in Doing (2026-11-04).
 *
 * The queue only hands out a task once it is due, so a REPEATING task in Doing whose date is
 * already past now has had its date moved on: its run did the week's work and rolled it,
 * by completing it or by editing the date, and simply did not move the lane. AWTD-914 did
 * exactly that on 2026-10-30, and the release called it a run that "ended before finishing
 * it… continue from the branch", which was false.
 */
export function isFinishedOccurrence(task: DoingTask, now: Date): boolean {
  const repeating = (task.repeating ?? '').trim().toLowerCase()
  if (!repeating || repeating === 'never') return false
  if (!task.dueDateTime) return false
  return !isDueToStart(task, now)
}

/**
 * Park a finished occurrence in Waiting until its date. Its future due date IS the wait
 * condition (astrid-core waiting rules), so the server accepts the move, unassigns it, and its
 * settle job returns it to Ready when the date arrives. Deliberately NOT a release: no
 * RELEASE_MARKER, so it never counts toward the second-release handback.
 */
export async function parkFinishedOccurrence(input: {
  task: DoingTask
  now: Date
  api: Pick<DoingReleaseApi, 'setStatus' | 'comment'>
}): Promise<void> {
  const { task, now, api } = input
  await api.setStatus(task, WAITING_STATUS_ROLE)
  await api.comment(
    task,
    `📅 Scheduled for ${describeSchedule(task, now)} — parked in Waiting. It returns to Ready by itself when the date arrives. ` +
      `(This occurrence was finished and its date moved on, but it was left in Doing; it is not unfinished work.)`,
  )
}

/** The second release's comment: it hands the task back, and ends that attempt. */
const HANDBACK_RELEASE = `${RELEASE_MARKER} — for the second time`

/**
 * Releases since the last handback. A handback asks the person to "move it to Ready to
 * try again", so the try they ask for starts a fresh count: counting every release ever
 * bounced ADEV-61 straight back after one short run, three times (ADEV-75).
 */
export function countReleases(comments: ReleaseComment[]): number {
  const time = (comment: ReleaseComment) => (comment.createdAt ? new Date(comment.createdAt).getTime() : 0)
  const ordered = comments.every(comment => comment.createdAt) ? [...comments].sort((a, b) => time(a) - time(b)) : comments
  const lastHandback = ordered.findLastIndex(comment => (comment.content ?? '').startsWith(HANDBACK_RELEASE))
  return ordered.slice(lastHandback + 1).filter(comment => (comment.content ?? '').startsWith(RELEASE_MARKER)).length
}

/** Branch names that carry this task's id, e.g. `fix/awtd-1025-hide-chip` for AWTD-1025. */
export function branchesForTask(identifier: string | null | undefined, branches: string[]): string[] {
  if (!identifier) return []
  const needle = identifier.toLowerCase()
  return branches.filter(branch => {
    const name = branch.toLowerCase()
    const at = name.indexOf(needle)
    // Whole id only: AWTD-12 must not match awtd-125.
    return at !== -1 && !/[0-9]/.test(name.charAt(at + needle.length))
  })
}

/** Who gets a task handed back: its creator, unless an agent filed it. */
function handbackTarget(task: DoingTask): string | null {
  if (task.creator?.isAIAgent) return null
  return task.creatorId ?? task.creator?.id ?? null
}

/** One checkout's remote branches, as a release reads them (AWTD-1510). */
export interface CheckoutBranches {
  /** The repo the checkout is a clone of, e.g. `astrid-core` — how the comment names it. */
  name: string
  branches: string[]
  /** Branches already merged into its origin/main: finished work, never named. */
  merged?: string[]
}

/**
 * Where a release says the work is. Every checkout the board's workflow can touch is
 * searched (AWTD-1510: a Windows [core] task's branch is in astrid-core, not astrid-windows),
 * a found branch is named with its repo, and when nothing is found the comment says where it
 * looked rather than declaring a fresh start it cannot know about.
 */
export function describeTaskWork(input: {
  identifier: string | null | undefined
  checkouts: CheckoutBranches[]
  /** Named first, in the first checkout (the loop saved it in its own checkout). */
  savedBranch?: string | null
}): string {
  const saved = input.savedBranch?.trim()
  const found: Array<{ branch: string; repo: string | null }> = []
  input.checkouts.forEach((checkout, index) => {
    const merged = new Set(checkout.merged ?? [])
    const repo = checkout.name || null
    if (index === 0 && saved) found.push({ branch: saved, repo })
    for (const branch of branchesForTask(input.identifier, checkout.branches)) {
      if (merged.has(branch) || (index === 0 && branch === saved)) continue
      found.push({ branch, repo })
    }
  })
  if (found.length === 0 && saved) found.push({ branch: saved, repo: null })
  // One checkout with no name is the legacy single-repo call: nothing to disambiguate.
  const qualify = input.checkouts.length > 1 || input.checkouts.some(c => c.name)
  if (found.length > 0) {
    const list = found.map(f => `\`${f.branch}\`${qualify && f.repo ? ` in ${f.repo}` : ''}`).join(', ')
    return ` Its work so far is on ${list} — continue from there rather than starting over; it has not passed the gates.`
  }
  const names = input.checkouts.map(c => c.name).filter(Boolean)
  return ` No branch carrying its id was found in the checkouts this loop can see${names.length ? ` (${names.join(', ')})` : ''}.`
}

/**
 * Release one claim. The caller has already decided it is releasable (a claim
 * this run made, or an abandoned one); this decides WHERE it goes and says why.
 */
export async function releaseDoingClaim(input: {
  task: DoingTask
  comments: ReleaseComment[]
  /** The single-checkout form: the branches of the one repo searched. Ignored when `checkouts` is given. */
  branches: string[]
  /** Every checkout the board can touch, the loop's own first (AWTD-1510). */
  checkouts?: CheckoutBranches[]
  /**
   * The branch the loop saved this run's unfinished work on (`--saved-branch`), named
   * first. A `wip/fixall-…` snapshot carries no task id, so matching alone misses it (AWTD-1471).
   */
  savedBranch?: string | null
  /** Branches already merged into origin/main: finished work, never "continue from here" (AWTD-1471). */
  merged?: string[]
  why: string
  /** ADEV-236: the harness never started, and why. Back to Ready, never counted as a release. */
  couldNotStart?: string | null
  /** This key's personal agents: their work is handed back under their kind, the name the loop runs as. */
  ownAgents?: readonly OwnAgent[]
  api: DoingReleaseApi
}): Promise<ReleaseOutcome> {
  const { task, comments, why, api } = input
  if (input.couldNotStart) {
    await api.setStatus(task, READY_STATUS_ROLE)
    await api.comment(task, `${START_FAILURE_MARKER}: ${input.couldNotStart}. Nothing was attempted, so this ` +
      'does not count as a failed try. Back to Ready so the next run picks it up.')
    return { action: 'ready' }
  }
  const where = describeTaskWork({
    identifier: task.identifier,
    checkouts: input.checkouts ?? [{ name: '', branches: input.branches, merged: input.merged }],
    savedBranch: input.savedBranch,
  })

  if (countReleases(comments) >= 1) {
    const to = handbackTarget(task)
    const mailbox = harnessMailbox(task.assignee?.email, input.ownAgents)
    await api.handBack(task, to)
    await api.comment(
      task,
      `${HANDBACK_RELEASE}. ${why} A task that fails twice is not retried ` +
        `automatically (docs/FIXALL_WORKFLOW.md), so it is handed back${to ? ' to its creator' : ''} ` +
        `in the Inbox: split it, clarify it, or move it to Ready to try again.${where}` +
        (to && mailbox ? `\nAGENT-HANDBACK: ${mailbox}` : ''),
    )
    return { action: 'handback', to }
  }

  await api.setStatus(task, READY_STATUS_ROLE)
  await api.comment(task, `${RELEASE_MARKER}. ${why} Back to Ready so the next run picks it up.${where}`)
  return { action: 'ready' }
}
