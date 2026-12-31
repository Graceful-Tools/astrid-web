import { parseBlockedConditions } from '@/lib/ready-queue-scope'
import { agentBranchTaskId, changesWorkflowFiles } from './cloud-handoff'
import { findDestructiveStatements } from './destructive-migrations'
import type { MergedPullRequest } from './marker-landing'
import { WORKFLOW_GUARD_PATHS, workflowTierHolds, type PullRequestPatch } from './workflow-tier'
import {
  mayAgent,
  type MigrationKind,
  type OrchestrationAction,
  type OrchestrationPolicy,
} from '@/lib/orchestration-policy'
import { guardrailViolations, type ProjectGuardrail } from '@/lib/goals-guardrails'
import type { AutonomyField } from '@/lib/orchestration-autonomy'
import orchestrationFixture from '@/packages/astrid-rules/fixtures/orchestration.json'
/**
 * The decisions behind `scripts/land-and-deploy.ts` (AWTD-1250).
 *
 * Jon, 2026-10-13: *"Interactive sessions and automatic can deploy with clean
 * tests and monitor to make sure it works. Don't block on me."* An interactive
 * `/fixall` can run `gh` and does this itself. A scheduled `claude -p` session
 * cannot — `gh` is denied inside it — so the runner lands and deploys after the
 * run, the same arrangement that opens the PRs (`scripts/open-fixall-prs.ts`).
 *
 * Everything that decides whether production changes lives here, as pure
 * functions over already-fetched data, so it can be tested without a network,
 * a git checkout, or a deploy. The executable is the shell around it.
 */

/** A pull request as `gh pr list --json` reports it, plus its checks. */
export interface PullRequestSummary {
  headRefOid?: string
  /** ADEV-773: checks whose latest run on the base branch is red too (see `readBaseRedChecks`). */
  redOnBase?: string[]
  /** Revalidated against the current Astrid handoff, not merely a PR body. */
  cloudHandoffValid?: boolean
  /** ADEV-778: why the handoff marker does not name the head, when known. */
  cloudHandoffWhy?: string | null
  /**
   * ADEV-482: the board's owner answered "1 — Land it" in Astrid on a card naming this PR at this
   * head (personApprovedMerge). Lifts the holds that exist so that "a person decides".
   */
  personApproved?: boolean
  /** ADEV-491: the assignee's merge card names this head, open or approved (`mergeCardForHead`). */
  mergeCardForHead?: boolean
  /** ADEV-1399: the security review passed this head but rated it high risk, so only a person can clear it. */
  reviewRatedHighRisk?: boolean
  /** `gh pr list --json url`. */
  url?: string
  /** The handoff's AWAITING-DEPLOY marker is current: no release, redo claim or rework since (ADEV-200). */
  handoffCurrent?: boolean
  /** The board task an agent branch names, read with the handoff check (ADEV-200). */
  handoffTask?: { id: string; identifier?: string | null; assigneeEmail?: string | null }
  number: number
  headRefName: string
  /** The branch it merges into. Unread is not `main` (`baseBranchHold`). */
  baseRefName?: string
  title?: string
  body?: string
  isDraft?: boolean
  mergeable?: string
  mergeStateStatus?: string
  /**
   * `gh pr checks --json name,bucket,workflow`: bucket is pass | fail | pending | skipping | cancel.
   * `workflow` is the Actions workflow's name, empty for a commit status (ADEV-372).
   */
  checks?: PrCheck[]
  /** `gh pr list --json files`: the paths the PR changes (gh reports at most 100). */
  files?: Array<{ path: string }>
  /**
   * The changed lines of the PR's `.github/` files (`GET /pulls/{n}/files`), read only for PRs that
   * touch `.github/`. With them, a workflow change that touches no security declaration lands like
   * ordinary code (workflow-tier.ts); without them every `.github/` change waits for a person.
   */
  patches?: PullRequestPatch[]
}

/**
 * ADEV-1155: `mergeStateStatus` depends on who asks. The job token cannot merge a `.github/workflows/`
 * change, so GitHub answers BLOCKED for it where the lander token's read is CLEAN. When the token that
 * merges `pr` is not the one that listed it (`mergerDiffers`), judge it by the merging token's read.
 * An unreadable re-read keeps the listing's answer; a state that is still not CLEAN stays held.
 * BLOCKED can also mean branch protection (required reviews) that a bypass-capable lander token
 * reads past, so a re-read that reports REVIEW_REQUIRED or CHANGES_REQUESTED is never trusted.
 */
export function rereadForMerger<T extends { mergeable?: string; mergeStateStatus?: string }>(
  pr: T,
  mergerDiffers: boolean,
  readAsMerger: () => { mergeable?: string; mergeStateStatus?: string; reviewDecision?: string | null },
): T {
  if (!mergerDiffers) return pr
  try {
    const { mergeable, mergeStateStatus, reviewDecision } = readAsMerger()
    if (reviewDecision === 'REVIEW_REQUIRED' || reviewDecision === 'CHANGES_REQUESTED') return pr
    return { ...pr, mergeable: mergeable ?? pr.mergeable, mergeStateStatus: mergeStateStatus ?? pr.mergeStateStatus }
  } catch {
    return pr
  }
}

/**
 * Paths an agent PR may not land by itself (ADEV-42). `.github/` holds the
 * workflows (CI, the production deploy, this ship bot) and the composite
 * actions they run. Once the cloud token has the Workflows permission an agent
 * can edit them, so those PRs wait for a human merge.
 */
const HUMAN_REVIEW_PREFIXES = ['.github/']
/** `gh pr list --json files` stops at 100 paths; at the cap the rest are unseen. */
const GH_FILES_CAP = 100

/**
 * ADEV-520: a change to `.github/workflows/` that no approval can land, because the job holds no
 * token with the `workflows` permission (core#173, 2026-12-01: Jon merged it on GitHub after his tap
 * could not). Since the workflow lander (2026-12-05) the ship job mints one from the Astrid Agent CI
 * app; `canMergeWorkflows` says it did, and then nothing is held here. Held even when approved
 * otherwise, so the bot never claims what it cannot do. ADEV-677: the reason names the missing token
 * rather than "a person merges this one", because a local `fixall:held` dry run never holds it and
 * that wording sent a mergeable core PR to Jon.
 */
export function workflowFileHold(files: Array<{ path: string }> | undefined, canMergeWorkflows = false): string | null {
  if (canMergeWorkflows) return null
  const hit = changesWorkflowFiles(files)
  return hit.length ? `changes ${hit.join(', ')} — this run cannot merge workflow files: it holds no workflow lander token (ASTRID_LANDER_GH_TOKEN) for this repository. The Agent ship job holds one for astrid-web and astrid-core only, and a local dry run never does` : null
}

/**
 * Why this PR's changed files keep it from landing without a human, or null. With `patches`, a
 * `.github/` change that touches no security declaration and no guard file is not held
 * (workflow-tier.ts); the rest wait for the owner's tap on the merge card.
 */
export function protectedPathHold(files: Array<{ path: string }> | undefined, patches?: PullRequestPatch[]): string | null {
  if (!files) return 'changed files were not read — a human merges this one'
  if (files.length >= GH_FILES_CAP) return `${files.length}+ changed files; gh lists only ${GH_FILES_CAP}, so a human merges this one`
  if (patches) {
    const holds = workflowTierHolds(files, patches)
    return holds.length ? `${holds.slice(0, 3).join('; ')}${holds.length > 3 ? '; …' : ''} — a person approves this one in Astrid` : null
  }
  const hit = files.map(file => file.path).filter(path => HUMAN_REVIEW_PREFIXES.some(prefix => path.startsWith(prefix)) || WORKFLOW_GUARD_PATHS.includes(path))
  return hit.length ? `changes ${hit.join(', ')} — a human reviews workflow changes` : null
}

/** Does this PR touch `.github/` or a guard file, so its patches decide its tier? */
export function needsWorkflowPatches(files: Array<{ path: string }> | undefined): boolean {
  return (files ?? []).some(file => file.path.startsWith('.github/') || WORKFLOW_GUARD_PATHS.includes(file.path))
}

/**
 * ADEV-1483: a PR into any other branch (a stacked PR) never reaches `main`, so merging it ships
 * nothing. GitHub retargets it to `main` once its base branch is merged and deleted.
 */
export function baseBranchHold(pr: { baseRefName?: string }): string | null {
  return pr.baseRefName === 'main' ? null : `PR targets ${pr.baseRefName ?? 'an unknown base'}, not main`
}

/** The check `.github/workflows/agent-security-review.yml` posts on the head SHA (ADEV-372). */
export const SECURITY_REVIEW_CHECK = 'agent-security-review'

/** That workflow's `name:`. Only its run counts: a commit status or another job could reuse the check name. */
export const SECURITY_REVIEW_WORKFLOW = 'Agent Security Review'

/**
 * ADEV-372, the middle tier: paths that decide who may act or what ships. An agent PR touching
 * them lands only once a second agent has reviewed the diff. Keep in step with the `paths:` filter
 * of agent-security-review.yml (tests/scripts/land-and-deploy-security-review.test.ts reads both).
 * `package.json` is listed whole: gh reports paths, not hunks, so a scripts change cannot be told
 * from a dependency change. `package-lock.json` alone is the Socket gate's.
 */
const SENSITIVE_PATH_PATTERNS = [
  /^scripts\/(lib\/)?land-and-deploy/,
  /^scripts\/lib\/workflow-tier\.ts$/,
  /^\.github\//,
  /^scripts\/(lib\/)?check-destructive-migrations/,
  /^scripts\/lib\/destructive-migrations\.ts$/,
  /^scripts\/lib\/cloud-handoff\.ts$/,
  /^scripts\/deploy-preview\.sh$/,
  /^prisma\/migrations\//,
  /^prisma\/schema\.prisma$/,
  /^(src\/)?middleware/,
  /^lib\/api-auth/,
  /^lib\/list-permissions\.ts$/,
  /^app\/api\/auth\//,
  /^package\.json$/,
  /^scripts\/(lib\/)?security-review-verdict\.mjs$/,
]

/** The changed paths that need the second-agent review. */
export function sensitivePaths(files: Array<{ path: string }> | undefined): string[] {
  return (files ?? []).map(file => file.path).filter(path => SENSITIVE_PATH_PATTERNS.some(re => re.test(path)))
}

/**
 * Why a sensitive PR has not earned its landing yet, or null. Only a PASSING run of the review
 * workflow itself lifts the hold. Its own first review found the name alone could be satisfied by
 * any check or commit status. The workflow is green only for pass with low or medium risk, so a
 * high-risk pass stays held for a person too.
 */
export function securityReviewHold(pr: PullRequestSummary): string | null {
  const hit = sensitivePaths(pr.files)
  if (!hit.length) return null
  const review = (pr.checks ?? []).filter(check => check.name === SECURITY_REVIEW_CHECK && check.workflow === SECURITY_REVIEW_WORKFLOW)
  if (review.length && review.every(check => check.bucket === 'pass')) return null
  if (review.some(check => check.bucket === 'fail' || check.bucket === 'cancel')) {
    return `changes ${hit.slice(0, 3).join(', ')}${hit.length > 3 ? ', …' : ''} — ${SECURITY_REVIEW_CHECK} failed or rated it high risk, so a person decides`
  }
  return `changes ${hit.slice(0, 3).join(', ')}${hit.length > 3 ? ', …' : ''} — waiting for the ${SECURITY_REVIEW_CHECK} check`
}

/** ADEV-325: a reviewer can only vouch for files gh actually listed. */
function reviewedPathsVisible(files: Array<{ path: string }> | undefined): boolean {
  return !!files && files.length < GH_FILES_CAP
}

/**
 * The line `scripts/open-fixall-prs.ts` writes into every PR it opens.
 *
 * This is what makes auto-landing safe to switch on in a repo that already has
 * twenty open PRs. A task id in the branch name is not enough: eight branches
 * named `fix/awtd-*` were open when this shipped, from runs that predate the
 * deploy permission, and Jon may have left any of them open on purpose. Only a
 * PR the runner itself opened is the runner's to land.
 */
export const RUNNER_PR_MARKER = 'scripts/open-fixall-prs.ts'

export interface LandDecision {
  land: PullRequestSummary[]
  skipped: Array<{ number: number; why: string }>
}

/** Buckets that are not a failure and not a wait. */
const BENIGN_BUCKETS = new Set(['pass', 'skipping', 'neutral'])

/**
 * Does this branch carry a task id?
 *
 * The gate that keeps this script to the loop's OWN work. Ten Dependabot major
 * bumps and a dozen human branches are open on this repo at any time; none of
 * them is this script's business, and a merge of one would be an agent landing
 * a change nobody asked it to land. Matched the same way
 * `branchesForCompletedTask` matches, whole id only, so `awtd-12` is not
 * `awtd-125`.
 */
export function carriesTaskId(branch: string): boolean {
  // An agent branch may name any board's id (AGENT_BRANCH); it lands only with a valid
  // cloud handoff, which checks that id against the task on this board.
  return agentBranchTaskId(branch) !== null || /(^|[^0-9a-z])awtd-(\d+)([^0-9]|$)/i.test(branch)
}

/** The task ids a branch names, uppercased, in the order they appear — an agent branch's own id first. */
export function taskIdsInBranch(branch: string): string[] {
  const agentId = agentBranchTaskId(branch)
  const awtd = [...branch.matchAll(/awtd-(\d+)/gi)].map(match => `AWTD-${match[1]}`)
  return agentId ? [agentId, ...awtd.filter(id => id !== agentId)] : awtd
}

/**
 * Which open PRs may be landed without a human.
 *
 * Deliberately strict, and every clause has a reason:
 *
 * - **a task id in the branch** — only the loop's own work (above).
 * - **into `main`** — anything else is merged where production never sees it.
 * - **not a draft** — a draft is an explicit "not yet".
 * - **MERGEABLE / CLEAN** — `DIRTY` means conflicts, and `BEHIND` or `BLOCKED`
 *   means a required check or review has not been satisfied. Landing either
 *   would be forcing something GitHub is holding back.
 * - **every check benign, at least one passing** — `pending` is the common case
 *   for a PR the runner opened minutes ago, and it is a *wait*, not a refusal:
 *   the next tick lands it. An empty check list is NOT green; it is a PR whose
 *   CI has not reported at all, which is how a red gate goes unnoticed.
 */
export function landablePullRequests(
  prs: PullRequestSummary[],
  options: { requireRunnerMarker?: boolean; only?: number[]; reviewed?: boolean; routine?: Set<number>; canMergeWorkflows?: boolean } = {},
): LandDecision {
  const requireMarker = options.requireRunnerMarker ?? true
  // `only` exists because of a real mis-land. Running with `--max-land 1` to
  // land one specific PR landed a DIFFERENT one: the cap takes the first
  // LANDABLE pr, and the intended PR happened to have a pending preview build,
  // so a green PR from another task was chosen instead and deployed. A cap
  // bounds how much ships; it does not express which. This does.
  const only = options.only?.length ? new Set(options.only) : null
  const land: PullRequestSummary[] = []
  const skipped: Array<{ number: number; why: string }> = []

  for (const pr of prs) {
    const checks = pr.checks ?? []
    // ADEV-482: once the owner approved in Astrid, a failed security review is advice they have
    // read, not a gate. It stops counting as red, and the UNSTABLE state it alone causes is fine.
    // Every other red check still holds the PR.
    const approvedReview = (check: { name: string; workflow?: string }) =>
      pr.personApproved === true && check.name === SECURITY_REVIEW_CHECK && check.workflow === SECURITY_REVIEW_WORKFLOW
    const failing = checks.filter(check => (check.bucket === 'fail' || check.bucket === 'cancel') && !approvedReview(check))
    const onlyApprovedRed = pr.mergeStateStatus === 'UNSTABLE' && !failing.length &&
      checks.some(check => check.bucket === 'fail' && approvedReview(check))
    const pending = checks.filter(check => check.bucket === 'pending')
    const passing = checks.filter(check => check.bucket === 'pass')

    if (only && !only.has(pr.number)) {
      skipped.push({ number: pr.number, why: 'not named by --pr' })
    } else if (!options.routine?.has(pr.number) && !carriesTaskId(pr.headRefName)) {
      skipped.push({ number: pr.number, why: `not the loop's work (${pr.headRefName})` })
    } else if (requireMarker && !pr.headRefName.startsWith('agent/') && !options.routine?.has(pr.number)) {
      // ADEV-372: a body string is typed by anyone. Only an agent branch with a valid board handoff is the runner's.
      skipped.push({ number: pr.number, why: 'not an agent handoff branch — a human merges this one' })
    } else if (pr.headRefName.startsWith('agent/') && pr.cloudHandoffValid !== true) {
      const detail = pr.cloudHandoffWhy ? ` (${pr.cloudHandoffWhy})` : ''
      skipped.push({ number: pr.number, why: `cloud handoff is absent, stale, or no longer eligible on the Astrid board${detail}` })
    } else if (baseBranchHold(pr)) {
      // Before every hold a person can lift: no approval makes this one reach main.
      skipped.push({ number: pr.number, why: baseBranchHold(pr)! })
    } else if (workflowFileHold(pr.files, options.canMergeWorkflows) && pr.personApproved === true) {
      skipped.push({ number: pr.number, why: workflowFileHold(pr.files, options.canMergeWorkflows)! })
    } else if (workflowFileHold(pr.files, options.canMergeWorkflows) && !protectedPathHold(pr.files, pr.patches)) {
      // An auto-tier workflow change still needs a token that can merge it.
      skipped.push({ number: pr.number, why: workflowFileHold(pr.files, options.canMergeWorkflows)! })
    } else if (protectedPathHold(pr.files, pr.patches) && pr.personApproved !== true && !(only && options.reviewed && reviewedPathsVisible(pr.files))) {
      // ADEV-325: `--reviewed --pr <n>` is a fixall session saying it read that PR's diff.
      // It lifts the workflow hold only for PRs named by `--pr`, never for unseen files.
      skipped.push({ number: pr.number, why: protectedPathHold(pr.files, pr.patches)! })
    } else if (securityReviewHold(pr) && pr.personApproved !== true &&
      // ADEV-325: a session that read the named PR's diff is that second reviewer for `.github/`,
      // which is sensitive only so an unattended workflow change gets one (workflow lander).
      !(only && options.reviewed && reviewedPathsVisible(pr.files) && sensitivePaths(pr.files).every(path => path.startsWith('.github/')))) {
      skipped.push({ number: pr.number, why: securityReviewHold(pr)! })
    } else if (pr.isDraft) {
      skipped.push({ number: pr.number, why: 'draft' })
    } else if (pr.mergeable === 'UNKNOWN') {
      // GitHub computes mergeability lazily; the first query after a push
      // answers UNKNOWN and a later one answers properly. Treating it as a
      // refusal would permanently hold back a perfectly mergeable PR.
      skipped.push({
        number: pr.number,
        why: 'mergeability not computed yet — the next tick can land it',
      })
    } else if (pr.mergeable && pr.mergeable !== 'MERGEABLE') {
      skipped.push({ number: pr.number, why: `not mergeable (${pr.mergeable})` })
    } else if (pr.mergeStateStatus && pr.mergeStateStatus !== 'CLEAN' && !onlyApprovedRed) {
      skipped.push({ number: pr.number, why: `merge state ${pr.mergeStateStatus}` })
    } else if (failing.length) {
      skipped.push({
        number: pr.number,
        why: `red: ${failing.map(check => check.name).join(', ')}`,
      })
    } else if (pending.length) {
      skipped.push({
        number: pr.number,
        why: `checks still running (${pending.length}) — the next tick can land it`,
      })
    } else if (!passing.length) {
      skipped.push({ number: pr.number, why: 'no check has reported yet' })
    } else if (checks.some(check => !BENIGN_BUCKETS.has(check.bucket) && !approvedReview(check))) {
      const odd = checks.filter(check => !BENIGN_BUCKETS.has(check.bucket) && !approvedReview(check))
      skipped.push({
        number: pr.number,
        why: `unrecognised check state: ${odd.map(c => `${c.name}=${c.bucket}`).join(', ')}`,
      })
    } else {
      land.push(pr)
    }
  }

  return { land, skipped }
}

/** Whether a PR adds or changes a Prisma migration (`gh pr list --json files`). */
export function carriesMigration(pr: PullRequestSummary): boolean {
  // Unread files (or the 100-path cap) cannot rule a migration out.
  if (!pr.files || pr.files.length >= GH_FILES_CAP) return true
  return pr.files.some(file => file.path.startsWith('prisma/migrations/'))
}

/**
 * Which landable PRs go in this tick's single deploy (ADEV-378).
 *
 * One deploy takes 13 to 17 minutes, so landing one PR per run made three parallel workers queue
 * behind each other. Land up to `max` and deploy once. A migration applies before the new code is
 * live, so it lands alone: never bundled with unrelated changes, and its failure has one suspect.
 *
 * Oldest first (ADEV-1605). `gh pr list` answers newest first, and in that order a waiting
 * migration cut every batch to its newest PR while never getting a turn itself. Now it lands when
 * it is the oldest, and until then the PRs around it go together without it.
 */
export function landBatch(land: PullRequestSummary[], max: number): PullRequestSummary[] {
  const oldestFirst = [...land].sort((a, b) => a.number - b.number)
  const batch = oldestFirst[0] && carriesMigration(oldestFirst[0])
    ? oldestFirst.slice(0, 1)
    : oldestFirst.filter(pr => !carriesMigration(pr))
  return batch.slice(0, Math.max(0, max))
}

/**
 * The held-back PRs that are waiting on CI rather than refused — ADEV-265.
 *
 * A run used to treat "checks still running" as "the next tick can land it". But the next tick
 * rarely came: GitHub fires agent-ship's schedule about every 6-9 hours, not every 30 minutes,
 * and the event the PR's CI raised on finishing could be cancelled in the concurrency queue. So
 * the run chains itself while any PR here is waiting, and these are the ones worth waiting for.
 *
 * `BLOCKED` counts only while a check is still running, which is GitHub blocking on a required
 * check. `BLOCKED` with every check finished waits on a person, and nothing here can help.
 * A check cancelled moments ago may be about to re-run, so it is waited for too (ADEV-1345).
 */
export function waitingOnChecks(prs: PullRequestSummary[], skipped: LandDecision['skipped']): number[] {
  const byNumber = new Map(prs.map(pr => [pr.number, pr]))
  return skipped.filter(({ number, why }) => {
    const checks = byNumber.get(number)?.checks ?? []
    const running = checks.some(check => check.bucket === 'pending')
    const rerun = checks.some(check => check.awaitingRerun)
    const red = checks.some(check => (check.bucket === 'fail' || check.bucket === 'cancel') && !check.awaitingRerun)
    if (why.endsWith(`waiting for the ${SECURITY_REVIEW_CHECK} check`) || why.startsWith('checks still running') || why.startsWith('mergeability not computed yet') ||
        why === 'no check has reported yet') return true
    if (red) return false
    return (why === 'merge state BLOCKED' && (running || rerun)) ||
      (rerun && (why === 'merge state UNSTABLE' || why.startsWith('red: ')))
  }).map(({ number }) => number)
}

/**
 * The commit production serves, as a git base for "what would the next deploy ship" (ADEV-405).
 *
 * `/api/health` reports the deployed commit, and it is the source of truth. `origin/prod` only
 * follows it when the deploy's last step can push, and GitHub refuses that push whenever the new
 * commits change `.github/workflows/` (the job token has no `workflows` permission). On
 * 2026-11-28 `prod` stuck at 5a836f1 while production served c87db81. So: the health sha when it
 * is a commit on main, else `origin/prod`. An unknown or malformed sha never wins.
 */
export function servedBase(input: { healthSha: string | null; onMain: (sha: string) => boolean }): string {
  const sha = input.healthSha?.trim() ?? ''
  if (/^[0-9a-f]{7,40}$/i.test(sha) && input.onMain(sha)) return sha
  return 'origin/prod'
}

/**
 * Migration files waiting to be applied, from
 * `git diff --name-only <served> origin/main -- prisma/migrations/`, where `<served>` is
 * `servedBase` (production's commit, else `origin/prod`).
 *
 * `origin/prod` is what production is serving — only a successful deploy moves
 * it (`scripts/advance-prod-branch.sh`) — so this diff is exactly "what the
 * next deploy would apply".
 *
 * WHY A DESTRUCTIVE ONE IS A STOP AND NOT A WARNING. `database-migration` runs
 * BEFORE `deploy-production` and does not depend on it, so a `DROP` lands while
 * the code that stops reading the dropped thing is still pending. On 2026-09-18
 * four TaskList columns dropped, the deploy hung and was cancelled, and the old
 * build 500'd on every list read — a DROP cannot be undone by redeploying. No
 * amount of green tests makes that reversible, which is why "all tests green"
 * does not license it. Additive migrations ship (AWTD-1680): see
 * `migrationHold`.
 */
export function pendingMigrations(diffOutput: string): string[] {
  const dirs = new Set<string>()
  for (const line of diffOutput.split('\n')) {
    const path = line.trim()
    if (!path) continue
    const match = /^prisma\/migrations\/([^/]+)\//.exec(path)
    if (match && match[1] !== 'migration_lock.toml') dirs.add(match[1])
  }
  return [...dirs].sort()
}

/**
 * Did the merge land, despite `gh pr merge` exiting non-zero?
 *
 * Learned the hard way on 2026-10-13, on this script's own first real run.
 * `gh pr merge --delete-branch` merges server-side and THEN does local git
 * work to tidy the branch up — and the local half failed on a dirty tree:
 *
 *   failed to run git: error: Your local changes to the following files would
 *   be overwritten by checkout: scripts/land-and-deploy.ts
 *
 * So the exit code said failure about a PR that was already merged, and the
 * script reported "could not land #419" while the deploy it then dispatched
 * shipped exactly that merge. Unattended, that is the worst shape of wrong: a
 * deploy goes out and the list chat says nothing landed.
 *
 * The exit code is therefore not the answer — GitHub is. Ask it.
 */
export function landedDespiteError(stateAfterAttempt: string | undefined): boolean {
  return stateAfterAttempt === 'MERGED'
}

export type DeployVerdict =
  | { deploy: true }
  | { deploy: false; code: number; reason: string; approval?: 'deploy' | 'migrate' }

/**
 * ADEV-20: the policy the runner falls back to when none is stored on Astrid's project or board, or
 * the policy endpoint cannot be read: the core fixture's `astridPolicy`, which is what
 * docs/FIXALL_WORKFLOW.md → Autonomy describes. A stored policy always wins over it.
 */
export function astridFallbackPolicy(): OrchestrationPolicy {
  const { autonomy, escalation } = orchestrationFixture.astridPolicy
  return {
    routing: { assignTo: null, agents: null },
    autonomy: autonomy as OrchestrationPolicy['autonomy'],
    escalation: escalation as OrchestrationPolicy['escalation'],
  }
}

/** The kind of the pending migrations: destructive if any is, or cannot be read; null when none. */
export function migrationKind(pending: PendingMigration[]): MigrationKind | null {
  if (!pending.length) return null
  return migrationHold(pending) ? 'destructive' : 'additive'
}

/**
 * Why the stored policy keeps this agent from doing `action` alone, or null when it may. Only the
 * answers `ask` and `never` hold; the question itself is the core's (`orchestrationMay`).
 */
export function policyHold(
  policy: OrchestrationPolicy,
  agent: string,
  action: OrchestrationAction,
  migration?: MigrationKind | null,
): string | null {
  const answer = mayAgent(policy, agent, action, migration)
  if (answer.decision === 'allowed') return null
  const what = action === 'migrate' ? `${migration ?? 'unclassified'} migration` : action
  return `the orchestration policy says ${answer.decision} for ${what} (${answer.reason}) — ${
    answer.decision === 'ask' ? 'a person approves it' : 'it is not for an agent'
  }`
}

/**
 * ADEV-182: why an enforced guardrail of the project blocks `fields`, or null when none does. A
 * violated guardrail holds the action whatever the policy otherwise allows, and names the guardrail
 * so the person reading the chat can fix the policy or the guardrail.
 */
export function guardrailHold(
  guardrails: ProjectGuardrail[] | undefined,
  policy: OrchestrationPolicy,
  fields: AutonomyField[],
): string | null {
  if (!guardrails?.length) return null
  const violated = guardrailViolations(guardrails, policy, fields)
  if (!violated.length) return null
  return `enforced guardrail violated — ${violated.map(v => `"${v.statement}" [${v.guardrailId}]: ${v.reason}`).join('; ')}`
}

export function automaticDeployHold(runs: Array<{ status: string; conclusion: string | null }>): string | null {
  if (runs.some(run => run.status !== 'completed')) return 'a deploy of this commit is already in progress'
  if (runs.some(run => run.conclusion === 'success')) return 'this commit already had a successful deploy; reconcile health rather than redeploying'
  if (runs.filter(run => ['failure', 'cancelled', 'timed_out'].includes(run.conclusion ?? '')).length >= 2) {
    return 'two deploy attempts failed for this commit; a human must investigate before another attempt'
  }
  return null
}

/** A pending migration and its SQL; `sql` is null when it could not be read. */
export interface PendingMigration {
  name: string
  sql: string | null
}

export const migrationSqlPath = (name: string) => `prisma/migrations/${name}/migration.sql`

/**
 * Why the pending migrations hold the deploy, or null when they may ship
 * (AWTD-1680).
 *
 * Jon, 2026-11-15: additive migrations — a new table, a nullable column, an
 * index — ship autonomously; only destructive or data-rewriting ones wait for
 * him. "Destructive" is exactly what the workflow's own
 * `check-destructive-migrations` step refuses without
 * `allow_destructive_migrations`, because both read
 * scripts/lib/destructive-migrations.ts. A migration whose SQL could not be read
 * holds too: a check that cannot establish safety must not report safety.
 */
export function migrationHold(pending: PendingMigration[]): string | null {
  const unreadable = pending.filter(migration => migration.sql === null)
  if (unreadable.length) {
    return `could not read the SQL of pending migration(s) ${unreadable
      .map(migration => migrationSqlPath(migration.name))
      .join(', ')}, so they cannot be shown to be additive — Jon's call`
  }
  const offences = pending.flatMap(migration =>
    findDestructiveStatements(migration.sql ?? '').map(statement => {
      const sql = statement.statement.length > 160 ? `${statement.statement.slice(0, 157)}...` : statement.statement
      return `${statement.kind} in ${migrationSqlPath(migration.name)}: \`${sql}\``
    }),
  )
  if (!offences.length) return null
  return `destructive pending migration — it applies during the deploy, before the new code is live: ${offences.join('; ')} — Jon's call`
}

/**
 * What an approval card for a held deploy says (AWTD-1694): exactly what will run, so the person
 * who taps Approve is approving this and nothing else. A migration is the only hold today, and
 * `migrate` dispatches with `allow_destructive_migrations=true`, so the card says what that asserts.
 */
export function migrationApprovalSummary(input: { sha: string; hold: string; pending: PendingMigration[] }): string {
  const lines = [
    `**Approval needed to deploy \`${input.sha.slice(0, 8)}\` with its pending migration(s).**`,
    '',
    `We recommend #1, accepting that the migration applies before the new code is live and a redeploy cannot undo it.`,
    '',
    `**Decision:** Ship \`${input.sha.slice(0, 8)}\` with its migration?`,
    '',
    '- **1.** Ship now (recommended): Approve on this card',
    '- **2.** Ship with a change: reply with what to change; a new push needs a new card',
    '- **3.** Hold: Decline on this card, with a reason',
    '',
    '| Option | Data risk | Reversibility | User impact | Delay cost |',
    '| --- | --- | --- | --- | --- |',
    '| 1. Ship now | ~ applies to production data before the code is live | - a redeploy cannot undo it | + the change reaches users today | + none |',
    '| 2. Ship with a change | + the change is reviewed first | + nothing applied yet | ~ users wait for the revised commit | - a new push and a new card |',
    '| 3. Hold | + nothing applied | + nothing to undo | - the work stays unreleased | - waits for you |',
    '',
    '- **Data risk:** what the migration can change in production rows or access.',
    '- **Reversibility:** whether a redeploy undoes it.',
    '- **User impact:** who sees the change, and when.',
    '- **Delay cost:** what waiting costs.',
    '',
    `Held because: ${input.hold}`,
    '',
    `Pending: ${input.pending.map(migration => `\`${migrationSqlPath(migration.name)}\``).join(', ') || '(none listed)'}`,
    '',
    `Approve runs \`production-deployment.yml\` on \`main\` at exactly \`${input.sha}\` with \`allow_destructive_migrations=true\`. ` +
      'That states, on the record, that the code which stopped using whatever the migration drops or rewrites is already live ' +
      '(docs/CLI_OPERATIONS.md, a destructive migration takes two deploys). If it is not, decline. ' +
      'A newer commit on `main` makes the deploy refuse, and needs a new card.',
  ]
  return lines.join('\n')
}

/**
 * The last gate before production changes.
 *
 * Ordered by how expensive the mistake is, not by how likely: a destructive
 * migration that cannot be undone outranks a red gate that can simply be fixed, and both
 * outrank having nothing to ship.
 */
export function deployVerdict(input: {
  landedOrAlreadyOnMain: boolean
  pending: PendingMigration[]
  predeployGreen: boolean
  allowDestructive?: boolean
  /** ADEV-20: the stored policy and the agent asking. Absent, only the destructive-migration rule applies. */
  policy?: OrchestrationPolicy
  agent?: string
  /** ADEV-182: the project's guardrails; an enforced one the policy breaks holds the action. */
  guardrails?: ProjectGuardrail[]
}): DeployVerdict {
  if (input.allowDestructive) {
    // There is no code path that should set this. It exists so that if one is
    // ever added, it fails here rather than in production.
    return {
      deploy: false,
      code: 2,
      reason:
        'allow_destructive_migrations is never set by the loop — a human states, on the record, that the code is already live',
    }
  }
  const hold = migrationHold(input.pending)
  if (hold) return { deploy: false, code: 3, reason: hold }
  const { policy, agent = 'claude' } = input
  if (policy) {
    const fields: AutonomyField[] = ['deploy']
    if (input.pending.length) fields.push(migrationKind(input.pending) === 'destructive' ? 'migrateDestructive' : 'migrateAdditive')
    const guarded = guardrailHold(input.guardrails, policy, fields)
    if (guarded) return { deploy: false, code: 3, reason: guarded }
  }
  if (policy && input.pending.length) {
    const kind = migrationKind(input.pending)
    const migrate = policyHold(policy, agent, 'migrate', kind)
    if (migrate) {
      const ask = mayAgent(policy, agent, 'migrate', kind).mustAsk
      return { deploy: false, code: 3, reason: migrate, ...(ask ? { approval: 'migrate' as const } : {}) }
    }
  }
  // Before the gate, deliberately. A tick with nothing to ship does not run
  // predeploy at all, so `predeployGreen` is false for want of asking — and
  // reporting that as "the gate is red" would be a false alarm on every quiet
  // tick. The dry run said exactly that before this was reordered.
  if (!input.landedOrAlreadyOnMain) {
    return { deploy: false, code: 0, reason: 'nothing new to deploy' }
  }
  if (!input.predeployGreen) {
    return { deploy: false, code: 4, reason: 'predeploy is red on the merged main' }
  }
  if (policy) {
    const deploy = policyHold(policy, agent, 'deploy')
    if (deploy) {
      const ask = mayAgent(policy, agent, 'deploy').mustAsk
      return { deploy: false, code: 3, reason: deploy, ...(ask ? { approval: 'deploy' as const } : {}) }
    }
  }
  return { deploy: true }
}

/**
 * Did production end up serving the commit we deployed?
 *
 * The CLI's own exit code is not this answer. On 2026-09-18 the job reported
 * FAILED about a deploy that had gone out, and the health check — `needs:` that
 * job — was skipped on the one run where production was actually down. So the
 * question is asked of production, and a mismatch is a failure even when every
 * step above it was green.
 */
export function deployLanded(input: {
  expectedSha: string
  servingSha: string | null
}): { ok: boolean; reason?: string } {
  if (!input.servingSha) return { ok: false, reason: 'production did not report a commitSha' }
  if (!input.expectedSha) return { ok: false, reason: 'no expected sha to compare against' }
  // /api/health reports the full sha; compare on the shorter of the two so a
  // caller passing a short sha is not told production is wrong.
  const width = Math.min(input.expectedSha.length, input.servingSha.length, 40)
  if (input.expectedSha.slice(0, width) !== input.servingSha.slice(0, width)) {
    return {
      ok: false,
      reason: `production is serving ${input.servingSha.slice(0, 8)}, expected ${input.expectedSha.slice(0, 8)}`,
    }
  }
  return { ok: true }
}

/** A task a run finished and left incomplete with `AWAITING-DEPLOY: <sha>`. */
export interface AwaitingDeployTask {
  id: string
  identifier?: string | null
  /** The commit production has to serve. */
  sha: string
  /** Where the board has it now: `doing` until its work is on main, then `testing` (ADEV-783). */
  statusRole?: string | null
  /** The live report was already made for this handoff. */
  reported?: boolean
  /** ADEV-1273: the merged PR this handoff's commit missed, when no open PR carries it. */
  unlanded?: MergedPullRequest
  /** When the current handoff was posted (ms), 0 when unknown. */
  handoffAt?: number
}

/**
 * Which awaiting-deploy tasks production now serves (AWTD-1278).
 *
 * Done means deployed, so a scheduled run leaves finished work incomplete and
 * this is what finishes it. The question goes to PRODUCTION — the sha
 * `/api/health` reports — not to "a deploy ran this tick": a deploy that failed
 * completes nothing, and a deploy dispatched by hand still counts. `contains`
 * is `git merge-base --is-ancestor <commit> <tip>`, so a later deploy carrying
 * the commit counts too.
 */
export function tasksProductionServes(input: {
  servingSha: string | null
  awaiting: AwaitingDeployTask[]
  contains: (commit: string, tip: string) => boolean
}): AwaitingDeployTask[] {
  const { servingSha } = input
  if (!servingSha) return []
  return input.awaiting.filter(task => input.contains(task.sha, servingSha))
}

/** The first words of the report that production serves a task (ADEV-783). */
export const LIVE_REPORT_PREFIX = '🚀 Live in production at'

/** The first words of the report that a core task's PR merged (ADEV-783). */
export const MERGED_REPORT_PREFIX = '✅ Merged:'

/**
 * ADEV-783: the one report an agent makes once its work is live. The task stays in Testing and a
 * person moves it to Done. It must not carry a marker line itself.
 */
export function deployedCompletionComment(input: { sha: string; servingSha: string }): string {
  return (
    `${LIVE_REPORT_PREFIX} \`${input.servingSha.slice(0, 8)}\`, which contains this ` +
    `task's commit \`${input.sha.slice(0, 8)}\`. The task stays in Testing; a person moves it to Done. ` +
    'Reported by the runner (scripts/land-and-deploy.ts).'
  )
}

/**
 * ADEV-783: has the live/merged report already been made for the CURRENT handoff? A task now stays
 * in Testing with its marker, so without this every tick would report it again. True when a comment
 * starting with `prefix` is at least as new as the newest comment carrying a handoff marker.
 */
export function reportedSinceHandoff(
  comments: Array<{ content?: string | null; createdAt?: string | Date | null }>,
  prefix: string,
): boolean {
  const handoff = newestHandoffAt(comments)
  return comments.some(c => (c.content ?? '').trimStart().startsWith(prefix) && commentAt(c) >= handoff)
}

const commentAt = (c: { createdAt?: string | Date | null }) => (c.createdAt ? new Date(c.createdAt).getTime() || 0 : 0)

/** When the newest comment carrying a handoff marker was posted (ms), 0 when none was. */
export function newestHandoffAt(comments: Array<{ content?: string | null; createdAt?: string | Date | null }>): number {
  return comments
    .filter(c => /^\s*awaiting-merge:/im.test(c.content ?? '') || parseBlockedConditions([{ content: c.content ?? '' }]).awaitingDeploy)
    .reduce((newest, c) => Math.max(newest, commentAt(c)), 0)
}

/**
 * ADEV-783: work on `main` moves to Testing and only a person moves it to Done. Agents still
 * complete what must complete to carry on: a repeating task rolls to its next date only when
 * completed, and a `closedReason` task was closed as not done.
 */
export function agentMayComplete(task: { repeating?: string | null; closedReason?: string | null }): boolean {
  return Boolean(task.closedReason) || (task.repeating != null && task.repeating !== 'never')
}

/** A `blocks` entry: the v1 task sends the blocked task's id (ADEV-827); the object form is still read. */
export type BlockedTaskRef = string | { id?: string | null; completed?: boolean }

/** Open tasks waiting on `task`: remove it as their blocker and the server wakes them. */
export function blockedTasksToWake(task: { blocks?: BlockedTaskRef[] }): string[] {
  return (task.blocks ?? []).flatMap(blocked => {
    if (typeof blocked === 'string') return blocked ? [blocked] : []
    return blocked && !blocked.completed && blocked.id ? [blocked.id] : []
  })
}

/** The run news, for the list chat. One place, so the wording cannot drift. */
export interface DeployRunView {
  status: string
  conclusion: string | null
  jobs: Array<{ name: string; conclusion: string | null }>
}

export type DeployRunOutcome =
  | { state: 'running' }
  | { state: 'succeeded' }
  | { state: 'failed'; failed: string[] }

/**
 * What the dispatched production run says, read by `status` FIRST (ADEV-268). A queued or
 * in-progress run has an empty `conclusion`, and reading that as "not success" once
 * reported a deploy that went on to succeed as "FAILED — production is unchanged".
 */
export function deployRunOutcome(view: DeployRunView): DeployRunOutcome {
  if (view.status !== 'completed') return { state: 'running' }
  if (view.conclusion === 'success') return { state: 'succeeded' }
  const failed = view.jobs
    .filter(job => job.conclusion && !['success', 'skipped'].includes(job.conclusion))
    .map(job => job.name)
  return { state: 'failed', failed: failed.length ? failed : [`run ${view.conclusion}`] }
}

export function summary(input: {
  landed: number[]
  skipped: Array<{ number: number; why: string }>
  verdict: DeployVerdict
  sha?: string
  runUrl?: string
  verified?: boolean
  dryRun?: boolean
  deferred?: number[]
  /** Jobs that failed in the dispatched run, if it did not succeed. */
  runFailed?: string[]
  /** The dispatched run had not finished when this tick stopped watching (ADEV-268). */
  runStillRunning?: boolean
  /** Awaiting-deploy tasks marked complete because production serves them (AWTD-1278). */
  completedTasks?: string[]
  /** astrid-core PRs merged this tick, as `<repo>#<n>` (AWTD-1682). */
  coreLanded?: string[]
  /** Awaiting-merge tasks marked complete because their core PR merged (AWTD-1682). */
  coreCompleted?: string[]
  /** Core PRs held back, by `<repo>#<n>`. */
  coreSkipped?: Array<{ ref: string; why: string }>
}): string {
  const lines: string[] = []
  const verb = input.dryRun ? 'Would land' : 'Landed'
  const landed = input.landed.length
    ? `${verb} ${input.landed.map(n => `#${n}`).join(', ')}.`
    : 'Nothing was landable this tick.'

  if (input.verdict.deploy && input.dryRun) {
    // A dry run dispatches nothing, so production still serves what it did
    // (AWTD-1429). `verified` is set for a dry run only to keep it clean.
    lines.push(
      `**Scheduled /fixall (web) dry run: would deploy \`${(input.sha ?? '').slice(0, 8)}\`.** ${landed}`,
    )
  } else if (input.verdict.deploy && !input.verified && input.runStillRunning) {
    // Not a failure and not an outage: the run is still going (ADEV-268). The awaiting
    // tasks stay in Doing, and the next tick verifies production and completes them.
    lines.push(`**Scheduled /fixall (web): the deploy is still running.** ${landed}`)
    lines.push(
      `Dispatched \`${(input.sha ?? '').slice(0, 8)}\`${input.runUrl ? ` (${input.runUrl})` : ''}; ` +
        'the next tick checks what production serves.',
    )
  } else if (input.verdict.deploy && !input.verified && input.runFailed?.length) {
    // Nothing reached production: `deploy-production` needs quality-gates to
    // have passed, so a red gate means the deploy job never ran. Saying
    // "deployed and could not verify" here would describe an outage that is
    // not happening.
    lines.push(`**Scheduled /fixall (web): the deploy run FAILED — production is unchanged.** ${landed}`)
    lines.push(
      `Failed: ${input.runFailed.join(', ')}${input.runUrl ? ` (${input.runUrl})` : ''}. ` +
        'Production is still serving what it served before.',
    )
  } else if (input.verdict.deploy && input.verified) {
    lines.push(`**Scheduled /fixall (web) deployed to production.** ${landed}`)
    lines.push(
      `Production is serving \`${(input.sha ?? '').slice(0, 8)}\`${input.runUrl ? ` (${input.runUrl})` : ''}.`,
    )
  } else if (input.verdict.deploy) {
    lines.push(`**Scheduled /fixall (web) deployed, and could NOT verify it.** ${landed}`)
    lines.push(
      `Expected production to serve \`${(input.sha ?? '').slice(0, 8)}\`${input.runUrl ? ` (${input.runUrl})` : ''} — it does not. Check before trusting the site.`,
    )
  } else if (input.verdict.code === 0) {
    lines.push(`**Scheduled /fixall (web): nothing to deploy.** ${landed}`)
  } else {
    lines.push(`**Scheduled /fixall (web) did NOT deploy.** ${landed}`)
    lines.push(input.verdict.reason)
  }

  if (input.completedTasks?.length) {
    lines.push('')
    lines.push(
      `${input.dryRun ? 'Would report' : 'Reported'} live in production, left in Testing for a person to complete: ${input.completedTasks.join(', ')}.`,
    )
  }

  if (input.coreLanded?.length) {
    lines.push('')
    lines.push(`${verb} ${input.coreLanded.join(', ')} — no deploy there, so merged is done.`)
  }
  if (input.coreCompleted?.length) {
    lines.push('')
    lines.push(
      `${input.dryRun ? 'Would move' : 'Moved'} to Testing — their astrid-core PR merged: ${input.coreCompleted.join(', ')}.`,
    )
  }

  if (input.deferred?.length) {
    lines.push('')
    lines.push(
      `Also green and waiting: ${input.deferred.map(n => `#${n}`).join(', ')} — left for the next tick so one deploy stays reviewable.`,
    )
  }

  const held = input.skipped.filter(s => !/next tick|not the loop/.test(s.why))
  if (held.length) {
    lines.push('')
    lines.push('Held back:')
    for (const skip of held) lines.push(`- #${skip.number} — ${skip.why}`)
  }
  const coreHeld = (input.coreSkipped ?? []).filter(s => !/next tick|not an agent handoff/.test(s.why))
  if (coreHeld.length) {
    lines.push('')
    lines.push('Held back on astrid-core and astrid-android:')
    for (const skip of coreHeld) lines.push(`- ${skip.ref} — ${skip.why}`)
  }

  return lines.join('\n')
}

/**
 * ADEV-400: what the `--gate` predeploy must NOT inherit from this script's own environment.
 *
 * `land-and-deploy.ts` loads the local env file into `process.env` (loadScriptEnv), and a child
 * process inherits all of it. Jon's local env file sets `NODE_ENV`, so the gate's `next build` ran
 * in development mode and failed prerendering /404 with "<Html> should not be imported outside of
 * pages/_document". That was every RED land gate on 2026-11-28 (ADEV-392, ADEV-400, f533ed3e),
 * while CI, other sessions and a plain shell, none of which load that file into the environment,
 * passed the same commits.
 */
export const GATE_UNSET_ENV = ['NODE_ENV'] as const

/** The environment the gate's setup and predeploy run with: this one minus GATE_UNSET_ENV. */
export function gateEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const unset: readonly string[] = GATE_UNSET_ENV
  return Object.fromEntries(Object.entries(env).filter(([key]) => !unset.includes(key))) as NodeJS.ProcessEnv
}

export interface GateStep {
  command: string
  args: string[]
  /** Directory the step runs in: the launching checkout or the throwaway worktree. */
  cwd: string
}

/**
 * ADEV-341: the `--gate` predeploy must judge the merged `origin/main`, not whatever the
 * launching checkout has out (a detached HEAD with an older `node_modules` read RED on a
 * green main). The plan checks the sha out in a throwaway worktree with its own `npm ci`;
 * the caller removes the worktree afterwards whatever the outcome.
 */
export function gatePlan(input: { repo: string; sha: string; worktree: string }): {
  setup: GateStep[]
  gate: GateStep
  cleanup: GateStep
} {
  const { repo, sha, worktree } = input
  return {
    setup: [
      { command: 'git', args: ['worktree', 'add', '--detach', worktree, sha], cwd: repo },
      { command: 'npm', args: ['ci'], cwd: worktree },
    ],
    gate: { command: 'npm', args: ['run', 'predeploy'], cwd: worktree },
    cleanup: { command: 'git', args: ['worktree', 'remove', '--force', worktree], cwd: repo },
  }
}

/** `awaitingRerun` (ADEV-1345): cancelled moments ago, so waiting rather than red. It never makes a PR landable. */
export type PrCheck = { name: string; bucket: string; workflow?: string; awaitingRerun?: boolean }

/** How long a cancelled check may wait for its re-run before it counts as red (ADEV-1345). */
const RERUN_GRACE_MS = 30 * 60_000

/** One `gh pr checks --json <fields>` read, or null. gh exits non-zero on a red or pending check, with the JSON on stdout. */
function readChecksJson(gh: (args: string[]) => string, args: string[], fields: string): PrCheck[] | null {
  let raw: string | null = null
  try {
    raw = gh(['pr', 'checks', ...args, '--json', fields])
  } catch (error) {
    const stdout = (error as { stdout?: Buffer | string }).stdout
    if (stdout) raw = stdout.toString()
  }
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * ADEV-1345: mark the checks that ended `cancel` less than RERUN_GRACE_MS ago.
 *
 * A macOS job that gets no runner ends `cancel` after about 15 minutes, and core's
 * rerun-unacquired.yml re-runs it seconds later. core#347 was sent back in those seconds. ADEV-741
 * looked for a job with no start time, but GitHub reports a real one (core#313). The job's steps and
 * annotation would say more, but the ship job's core token is minted without Actions or Checks access.
 * The wait ends because a job nobody re-runs would otherwise hold its task in Doing for good.
 *
 * Asked only when a check is cancelled. An end time that cannot be read excuses nothing.
 */
export function markAwaitingRerun(gh: (args: string[]) => string, args: string[], checks: PrCheck[], now = Date.now()): PrCheck[] {
  if (!checks.some(check => check.bucket === 'cancel')) return checks
  const ended: Array<PrCheck & { completedAt?: string | null }> = readChecksJson(gh, args, 'name,bucket,completedAt') ?? []
  const recent = (name: string) => {
    const rows = ended.filter(row => row.name === name && row.bucket === 'cancel')
    return rows.length > 0 && rows.every(row => now - Date.parse(row.completedAt ?? '') < RERUN_GRACE_MS)
  }
  return checks.map(check => check.bucket === 'cancel' && recent(check.name) ? { ...check, awaitingRerun: true } : check)
}

/**
 * `gh pr checks --json name,bucket,workflow` for one PR. gh exits non-zero when any check is
 * failing, which is a verdict and not an error, so its output is read either way.
 *
 * ADEV-499: on a PRIVATE repo the `workflow` field needs Actions read, which the sibling-repo
 * token does not have (astrid-vscode, astrid-code). gh then fails with no output, so a read that
 * yields nothing is asked again without `workflow`. A check with no workflow name never matches
 * the Agent Security Review check, so this forgives nothing.
 */
export function readPrChecks(gh: (args: string[]) => string, args: string[]): PrCheck[] {
  return readChecksJson(gh, args, 'name,bucket,workflow') ?? readChecksJson(gh, args, 'name,bucket') ?? []
}

/**
 * ADEV-773: names of the checks whose latest run on the base branch's head is red, so a PR whose
 * same-named check is red was not the one to break it. Only asked for when some check is red.
 * `repo` is `owner/name`; omit it for the current repo. A failed read answers none (the PR is
 * then judged on its own checks, as before).
 */
export function readBaseRedChecks(
  gh: (args: string[]) => string,
  checks: PrCheck[],
  repo = '{owner}/{repo}',
  base = 'main',
): string[] {
  if (!checks.some(check => check.bucket === 'fail' || check.bucket === 'cancel')) return []
  try {
    const raw = gh(['api', `repos/${repo}/commits/${base}/check-runs?per_page=100`,
      '--jq', '[.check_runs[] | {name, conclusion}]'])
    const runs = JSON.parse(raw) as Array<{ name: string; conclusion: string | null }>
    // A cancelled run is not red work (superseded, or no runner), so it excuses nothing.
    const failed = ['failure', 'timed_out', 'startup_failure']
    return [...new Set(runs.filter(r => r.conclusion && failed.includes(r.conclusion)).map(r => r.name))]
  } catch {
    return []
  }
}
