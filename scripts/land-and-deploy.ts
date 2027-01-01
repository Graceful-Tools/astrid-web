#!/usr/bin/env npx tsx
/**
 * Land this loop's green PRs and deploy `main` to production (AWTD-1250).
 *
 * Jon, 2026-10-13: *"Interactive sessions and automatic can deploy with clean
 * tests and monitor to make sure it works. Don't block on me."*
 *
 * `gh` is denied inside a scheduled `claude -p` session, so the session cannot
 * dispatch a workflow any more than it can open a PR. The runner calls this
 * after the run, next to `scripts/open-fixall-prs.ts`.
 *
 * It lands PRs from PREVIOUS runs, not the one just opened: a fresh PR's checks
 * take about ten minutes, and a loop that waited would spend its watchdog on CI.
 *
 * With `--list-id` it also finishes the board's `AWAITING-DEPLOY:` tasks once
 * production serves their commit (AWTD-1278) — done means deployed, so that is
 * when they complete.
 *
 * With `--core-repo <owner/name>` and `--list-id` it also lands astrid-core PRs that
 * cloud runs handed off with `AWAITING-MERGE: <repo>#<n> <sha>` (AWTD-1682): at most
 * `--max-land` a tick, under the same proof as a web cloud PR, merged with a merge commit
 * pinned to the inspected head. Core has no deploy, so each task whose PR is merged at
 * its recorded head is then completed, whoever merged it. Writes to that repo use
 * `ASTRID_CORE_GH_TOKEN`; without it the merge is skipped and the completions still run.
 *
 * Unattended, it first tests the web PRs it would land together, on a `ship-batch/` branch, and
 * lands them on a later pass once that is green (ADEV-1502, scripts/lib/ship-batch.ts).
 *
 * Usage:
 *   npx tsx scripts/land-and-deploy.ts [--repo <path>] [--list-id <id>]
 *                                      [--dry-run] [--gate] [--max-land <n>]
 *                                      [--include-hand-opened] [--pr <n>] [--reviewed]
 *                                      [--core-repo <owner/name>] [--merge-repo <owner/name>=<boardId>]
 *
 * Exit codes — chosen so the caller can tell "did not" from "could not":
 *   0  deployed and verified, or nothing to do
 *   2  refused: allow_destructive_migrations (never set by the loop)
 *   3  did not deploy: a destructive (or unreadable) pending migration needs a human
 *   4  did not deploy: the gate is red on the merged main
 *   5  deployed and could NOT verify production is serving it
 *   1  something broke (git, gh, network)
 *
 * The decisions live in scripts/lib/land-and-deploy.ts and are unit-tested in
 * tests/scripts/land-and-deploy.test.ts. This file is the shell: it gathers
 * facts, applies them, and reports.
 */

import { execFileSync } from 'child_process'
import { appendFileSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { isAwaitingDeployLane, parseBlockedConditions } from '@/lib/ready-queue-scope'
import { resolveAgentAuthorId } from './lib/agent-author'
import { agentEmail } from '@/lib/brand/agent-emails'
import { mayLandFrom, readOwnAgents, signerFor, type OwnAgent } from './lib/own-agents'
import { AGENT_BRANCH, branchMailbox, changesWorkflowFiles, cloudHandoffEligible, cloudHandoffHoldReason, mergeCardForHead, mergeCardReturn, personApprovedMerge, type CloudHandoffComment, type CloudHandoffTask } from './lib/cloud-handoff'
import { movedOnlyByMainMerge } from './lib/main-merge-range'
import { siblingMainMerge } from './lib/sibling-main-merge'
import { mainHasTree, planBatch, type BatchPlan } from './lib/ship-batch'
import {
  CORE_REPO,
  awaitingDeployCompletionHandoff,
  awaitingMergeCompletionLane,
  coreCompletionSigner,
  coreHandoffEligible,
  coreHandoffHoldReason,
  mergeHandoffHolders,
  orphanedHandoffAuthor,
  coreTasksMerged,
  landableCorePullRequests,
  latestHandoff,
  mergedCompletionComment,
  routineCorePullRequest,
  type AwaitingMergeTask,
  type CorePullRequest,
  type CorePullRequestState,
  type MergeHandoffHolder,
} from './lib/core-handoff'
import { isAwaitingDeploy, isAwaitingMerge } from './lib/doing-release'
import {
  mergeCardDue,
  refusedBranchPr,
  refusedBranchReason,
  settleDraft,
  staleCoreHandoff,
  stuckHolderFor,
  webMergeCardDue,
  type MergeCardDue,
} from './lib/stalled-handoff'
import { ratedHighRisk } from './lib/security-review-verdict.mjs'
import { foreignDeployMarker, markedShaIn, recoveryBranchFor, stuckHandoffComment, stuckHandoffKind } from './lib/stuck-handoff'
import {
  markerAddsNothing,
  markerLanding,
  markerOfAnotherPr,
  unlandedIsDue,
  unlandedMarkerComment,
  type MergedPullRequest,
  type PullRequestHead,
} from './lib/marker-landing'
import { remoteContains } from './lib/remote-history'
import { baseRedNote, coreReworkReason, reworkComment, reworkReason } from './lib/pr-rework'
import { markAwaitingRerun, readBaseRedChecks, readPrChecks, rereadForMerger } from './lib/land-and-deploy'
import type { PullRequestPatch } from './lib/workflow-tier'
import { boardTasksUrl } from './lib/board-read-url'
import { startPackagePublishes } from './lib/package-publish'
import { loadScriptEnv } from './lib/load-env'
import type { OrchestrationPolicy } from '@/lib/orchestration-policy'
import { storedGoalsAndGuardrails, type ProjectGuardrail } from '@/lib/goals-guardrails'
import { SweepApi } from './lib/sweep-api'
import { CommentCache, jobCommentCacheFile } from './lib/comment-cache'
import { SCRIPT_TOKEN_ENV, scriptClient } from './lib/script-client'
import {
  RUNNER_PR_MARKER,
  SECURITY_REVIEW_CHECK,
  SECURITY_REVIEW_WORKFLOW,
  carriesTaskId,
  deployedCompletionComment,
  LIVE_REPORT_PREFIX,
  MERGED_REPORT_PREFIX,
  reportedSinceHandoff,
  deployLanded,
  deployRunOutcome,
  landedDespiteError,
  deployVerdict,
  landablePullRequests,
  landBatch,
  needsWorkflowPatches,
  servedBase,
  astridFallbackPolicy,
  migrationApprovalSummary,
  migrationHold,
  policyHold,
  guardrailHold,
  migrationSqlPath,
  pendingMigrations,
  summary,
  tasksProductionServes,
  newestHandoffAt,
  taskIdsInBranch,
  automaticDeployHold,
  gatePlan,
  gateEnv,
  waitingOnChecks,
  type AwaitingDeployTask,
  type DeployRunOutcome,
  type DeployRunView,
  type PendingMigration,
  type PullRequestSummary,
} from './lib/land-and-deploy'

/** How long a tick follows the production run it dispatched (the job's own timeout is 55m). */
const DEPLOY_WATCH_MS = 40 * 60_000

// ADEV-400: the environment this script was launched with, BEFORE the local env file is loaded
// into it. The --gate predeploy runs with this snapshot: inheriting the loaded file made the
// gate differ from CI (NODE_ENV broke `next build`; other keys changed what unit tests saw).
const LAUNCH_ENV: NodeJS.ProcessEnv = { ...process.env }

loadScriptEnv()

const WORKFLOW = 'production-deployment.yml'
const API = 'https://astrid.cc'
const HEALTH_URL = `${API}/api/health`

interface Options {
  repo: string
  listId: string | null
  dryRun: boolean
  gate: boolean
  maxLand: number
  includeHandOpened: boolean
  only: number[]
  reviewed: boolean
  coreRepo: string | null
  /** ADEV-482: `owner/name=<boardId>` — another repo whose agent handoffs land like core's (astrid-android). */
  mergeRepos: Array<{ repo: string; listId: string }>
}

function parseArgs(argv: string[]): Options {
  const value = (flag: string) => {
    const index = argv.indexOf(flag)
    return index === -1 ? null : argv[index + 1] ?? null
  }
  return {
    repo: value('--repo') ?? process.cwd(),
    listId: value('--list-id'),
    dryRun: argv.includes('--dry-run'),
    gate: argv.includes('--gate'),
    // One deploy carries everything landed in the same tick, so a big batch is
    // a big deploy. Capped so the first tick after this shipped does not land a
    // backlog of green runner PRs at once; the rest go on the next tick.
    maxLand: Number(value('--max-land') ?? 5),
    // The runner-marker check is the UNATTENDED safeguard: it keeps a tick from
    // landing a PR a human opened and may be holding open on purpose. An
    // interactive run owns its own PR and can say so.
    includeHandOpened: argv.includes('--include-hand-opened'),
    // `--pr 420 --pr 421` lands exactly those. Without it, every landable PR
    // up to --max-land goes, which is what an unattended tick wants.
    only: argv.flatMap((arg, i) => (arg === '--pr' ? [Number(argv[i + 1])] : [])).filter(Boolean),
    coreRepo: value('--core-repo'),
    mergeRepos: argv.flatMap((arg, i) => {
      if (arg !== '--merge-repo') return []
      const [repo, listId] = (argv[i + 1] ?? '').split('=')
      return repo && listId ? [{ repo, listId }] : []
    }),
    // ADEV-325: the session read the diffs of the PRs it names with --pr, so their
    // workflow-path hold (ADEV-42) is lifted. Ignored without --pr.
    reviewed: argv.includes('--reviewed'),
  }
}

const options = parseArgs(process.argv.slice(2))

/**
 * ADEV-1425: comments the lane sweeps already read, kept while the board's `commentStamp` stands,
 * across the passes of one job. What decides a merge (openPullRequests, and the PR loop in
 * landAndCompleteCore) never uses it: the live handoff marker is read just before landing.
 */
const commentCache = new CommentCache(jobCommentCacheFile())

/** A SweepApi that reads lanes through the cache. Unsigned, so writes go through a signed one. */
const laneReader = (auth: Record<string, string>) =>
  new SweepApi(auth, options.dryRun, (...args) => log(args.join(' ')), null, fetch, API, commentCache)

let ownAgentsRead: Promise<OwnAgent[]> | null = null
/** This key's personal agents, read once a tick (ADEV-1403). */
const ownAgents = (accessToken: string) => ownAgentsRead ??= readOwnAgents({ accessToken, warn: log, apiBase: API })

/** Who signs a write about work held by the agent at `email`; null when that is no agent (signerFor). */
const signerOf = async (email: string | null | undefined, accessToken: string) =>
  signerFor(email, await ownAgents(accessToken), { accessToken, warn: log })

/** Run a command, returning stdout. Throws with the output on failure. */
function run(command: string, args: string[], timeoutMs = 120_000, env?: NodeJS.ProcessEnv): string {
  return execFileSync(command, args, {
    cwd: options.repo,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    ...(env ? { env } : {}),
  }).toString()
}

/**
 * The workflow lander (2026-12-05): an Astrid Agent CI app token with the `workflows` permission,
 * scoped to astrid-web and astrid-core and minted only in the ship job (environment `release`, main
 * only). Used for nothing but merging a PR that changes `.github/workflows/`. Absent until the app
 * holds that permission; then workflow PRs keep their old hold.
 */
const LANDER_TOKEN = process.env.ASTRID_LANDER_GH_TOKEN || ''
const canMergeWorkflows = LANDER_TOKEN !== ''

/** The env for a merge: the lander token when the PR changes workflow files, else the job's own. */
function mergeEnv(files: Array<{ path: string }> | undefined, fallbackToken?: string): NodeJS.ProcessEnv | undefined {
  if (canMergeWorkflows && changesWorkflowFiles(files).length) return { ...process.env, GH_TOKEN: LANDER_TOKEN }
  return fallbackToken ? { ...process.env, GH_TOKEN: fallbackToken } : undefined
}

/**
 * A PR's `.github/` patches, which decide its tier (workflow-tier.ts). Undefined when unread, and
 * then every `.github/` change waits for a person, as before.
 */
function readPatches(gh: (args: string[]) => string, repo: string, number: number): PullRequestPatch[] | undefined {
  try {
    const out = gh(['api', '--paginate', `repos/${repo}/pulls/${number}/files?per_page=100`,
      '--jq', '.[] | {path: .filename, status: .status, patch: .patch}'])
    return out.split('\n').filter(Boolean).map(line => JSON.parse(line) as PullRequestPatch)
  } catch (error) {
    log(`  ⚠️  #${number}: could not read its diff (${(error as Error).message.split('\n')[0]}) — any .github/ change waits for a person`)
    return undefined
  }
}

/** Run a command for its exit status only. */
function succeeds(command: string, args: string[], timeoutMs = 600_000, cwd = options.repo, env?: NodeJS.ProcessEnv): boolean {
  try {
    execFileSync(command, args, {
      cwd,
      env,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      stdio: 'pipe',
    })
    return true
  } catch {
    return false
  }
}

const log = (line: string) => console.log(line)

/** Tidy up the merged branch. Best effort: a leftover branch harms nothing. */
function deleteRemoteBranch(branch: string): void {
  try {
    run('gh', ['api', '-X', 'DELETE', `repos/{owner}/{repo}/git/refs/heads/${branch}`])
  } catch {
    // Already gone (the repo may delete on merge), or protected. Either is fine.
  }
}

async function servingSha(): Promise<string | null> {
  try {
    const response = await fetch(HEALTH_URL, { signal: AbortSignal.timeout(20_000) })
    if (!response.ok) return null
    const body = (await response.json()) as { commitSha?: string }
    return body.commitSha ?? null
  } catch {
    return null
  }
}

/**
 * Complete the board's tasks whose deploy production now serves (AWTD-1278).
 *
 * Done means deployed, so a run leaves finished work incomplete in Doing (or a
 * board's optional Testing column) with `AWAITING-DEPLOY: <sha>` (R6). This runs every tick, not only after a
 * deploy this tick made: a deploy dispatched by hand finishes them too, and one
 * that failed finishes nothing, because the question is put to production.
 * Best effort — a failure here leaves the task waiting for the next tick.
 */
interface BoardTask {
  id: string
  identifier?: string | null
  statusRole?: string | null
  completed?: boolean
  commentStamp?: string | null
  assignee?: { email?: string | null } | null
}

/** Recently merged PRs; empty when gh cannot answer. */
function readMergedPullRequests(): MergedPullRequest[] {
  try {
    const listed = JSON.parse(
      run('gh', ['pr', 'list', '--state', 'merged', '--limit', '100', '--json', 'number,headRefName,headRefOid,mergeCommit']),
    ) as Array<{ number: number; headRefName: string; headRefOid: string; mergeCommit?: { oid?: string } | null }>
    return listed.map(pr => ({
      number: pr.number,
      headRefName: pr.headRefName,
      headRefOid: pr.headRefOid,
      mergeCommit: pr.mergeCommit?.oid ?? null,
    }))
  } catch {
    return []
  }
}

let markerPrsCache: { openPrs: PullRequestHead[] | null; mergedPrs: MergedPullRequest[] } | null = null
/**
 * The PRs a handoff marker is judged against, read once, after this tick's landings (ADEV-1273).
 * Open first: a PR that merges between the two reads is then in both rather than in neither.
 */
function markerPullRequests() {
  if (markerPrsCache) return markerPrsCache
  let openPrs: PullRequestHead[] | null = null
  try {
    openPrs = JSON.parse(run('gh', ['pr', 'list', '--state', 'open', '--limit', '200', '--json', 'number,headRefName,headRefOid']))
  } catch (error) {
    log(`  ⚠️  open PRs unreadable (${(error as Error).message.split('\n')[0]}) — no merge commit stands in for a marker this tick`)
  }
  markerPrsCache = { openPrs, mergedPrs: readMergedPullRequests() }
  return markerPrsCache
}

const isAncestor = (commit: string, tip: string) => succeeds('git', ['merge-base', '--is-ancestor', commit, tip], 30_000)
const inThisRepo = (sha: string) => succeeds('git', ['cat-file', '-e', `${sha}^{commit}`], 30_000)

/** The runner's recovery branch holding `sha`, or null. */
function recoveryBranchHolding(sha: string): string | null {
  try {
    return recoveryBranchFor(run('git', ['branch', '-r', '--contains', sha], 30_000).split('\n'))
  } catch {
    return null // The commit is not in this checkout: name no recovery branch.
  }
}

/** The board's tasks in the awaiting-deploy lane with a current `AWAITING-DEPLOY: <sha>`, or null when the board could not be read. */
async function readAwaitingDeploy(listId: string) {
  let session: Awaited<ReturnType<typeof astridAuth>>
  try {
    session = await astridAuth()
  } catch (error) {
    log(`  ⚠️  awaiting-deploy check skipped: ${(error as Error).message.split('\n')[0]}`)
    return null
  }
  const { token, auth } = session
  const api = laneReader(auth)

  const boardResponse = await fetch(boardTasksUrl({ boardId: listId, limit: 500, commentStamps: true }), { headers: auth })
  if (!boardResponse.ok) {
    log(`  ⚠️  awaiting-deploy check skipped: board read failed with HTTP ${boardResponse.status}`)
    return null
  }
  const boardBody = (await boardResponse.json()) as { tasks?: unknown } | unknown[]
  const listed = (Array.isArray(boardBody) ? boardBody : (boardBody as { tasks?: unknown }).tasks) ?? []
  const finished = (listed as BoardTask[]).filter(isAwaitingDeployLane)

  // ADEV-546: plus a task its owner holds in Ready while they merge a workflow-file PR on GitHub.
  // The board listing may omit the owner fields, so read the task itself, and attribute the row
  // to the agent whose marker it is: the assignee is the owner, not an agent mailbox.
  for (const task of listed as Array<BoardTask & { assignee?: { id?: string } | null }>) {
    if (isAwaitingDeployLane(task) || task.completed || (task.statusRole ?? '').trim().toLowerCase() !== 'ready' || !task.assignee) continue
    const comments = (await api.comments(task)) as CloudHandoffComment[]
    if (!isAwaitingDeploy(comments)) continue
    const full = await fetch(`${API}/api/v1/tasks/${task.id}`, { headers: auth })
    const detail = full.ok ? ((await full.json()) as { task?: CloudHandoffTask }).task : undefined
    const handoff = detail ? awaitingDeployCompletionHandoff(detail, comments) : null
    if (handoff?.author?.email) finished.push({ ...task, assignee: { email: handoff.author.email } })
  }

  const awaiting: AwaitingDeployTask[] = []
  for (const task of finished) {
    const comments = await api.comments(task)
    // Only a CURRENT handoff: a task reopened after completion, released, or claimed
    // again for a redo still carries its old marker, and production already serves it.
    if (!isAwaitingDeploy(comments)) continue
    const marked = parseBlockedConditions(comments).awaitingDeploy
    if (!marked) continue
    // A commit whose branch was deleted is not in the checkout, but GitHub still serves it by sha.
    if (/^[0-9a-f]{40}$/.test(marked) && !inThisRepo(marked)) succeeds('git', ['fetch', '--quiet', 'origin', marked], 60_000)
    // ADEV-875, ADEV-1273: a merged PR's merge commit stands in for a marker that adds nothing to it.
    const landing = markerLanding({
      sha: marked,
      identifier: task.identifier,
      ...markerPullRequests(),
      contains: isAncestor,
      addsNothing: (marker, pr) => markerAddsNothing(args => run('git', args, 30_000), marker, pr),
    })
    awaiting.push({
      id: task.id, identifier: task.identifier, statusRole: task.statusRole,
      sha: landing.state === 'landed' ? landing.sha : marked,
      unlanded: landing.state === 'unlanded' ? landing.pr : undefined,
      reported: reportedSinceHandoff(comments, LIVE_REPORT_PREFIX),
      handoffAt: newestHandoffAt(comments),
    })
  }
  return { token, auth, finished, awaiting }
}

/**
 * AWTD-1694: a migration holds the deploy, so say so where a person can answer. Each awaiting-deploy
 * task gets an approval card bound to the merged commit; Approve dispatches the deploy.
 * One card per task and commit, so a tick that holds again posts nothing new. Best effort.
 */
async function postMigrationApprovalCards(listId: string, input: { sha: string; hold: string; pending: PendingMigration[]; action: 'deploy' | 'migrate' }): Promise<string[]> {
  const board = await readAwaitingDeploy(listId)
  if (!board?.awaiting.length) return []
  const summaryText = migrationApprovalSummary(input)
  const posted: string[] = []
  for (const task of board.awaiting) {
    const name = task.identifier ?? task.id
    if (options.dryRun) {
      log(`  would post a migration approval card on ${name}`)
      continue
    }
    const original = board.finished.find(row => row.id === task.id)
    const signer = await signerOf(original?.assignee?.email, board.token)
    if (!signer) continue
    const api = new SweepApi(board.auth, false, (...args) => log(args.join(' ')), signer.authorId)
    if (await api.requestApproval(task, { action: input.action, sha: input.sha, summary: summaryText })) posted.push(name)
  }
  return posted
}

/** Reports what production serves. A task whose commit missed its PR goes back to Ready, into `sentBack`. */
async function completeDeployedTasks(listId: string, sentBack: string[]): Promise<string[]> {
  const board = await readAwaitingDeploy(listId)
  if (!board) return []
  const { token, auth, finished, awaiting } = board
  if (!awaiting.length) return []

  const serving = await servingSha()
  const done = tasksProductionServes({
    servingSha: serving,
    awaiting,
    // An unknown commit (not fetched, squash-merged away) is "not yet", never "yes".
    contains: (commit, tip) => succeeds('git', ['merge-base', '--is-ancestor', commit, tip], 30_000),
  })
  const foreign: string[] = []
  for (const task of awaiting.filter(t => !done.includes(t))) {
    const name = task.identifier ?? task.id
    // ADEV-1131: an astrid-core commit in an AWAITING-DEPLOY line is never served by production.
    // Once it is on core's main the work has landed: report it and move the task to Testing.
    const inWeb = inThisRepo(task.sha)
    // ADEV-1273: only a commit known not to be core's may be called unlanded here.
    let notCore = inWeb
    if (!inWeb && !task.reported) {
      let status: string | null = null
      try {
        status = ghCore(['api', `repos/${CORE_REPO}/compare/main...${task.sha}`, '--jq', '.status']).trim() || null
      } catch (error) {
        // Not a core commit either (404), or the lookup failed.
        notCore = /HTTP 404/.test((error as Error).message)
      }
      if (foreignDeployMarker({ inWeb, coreCompareStatus: status })) {
        if (options.dryRun) log(`  would move ${name} to Testing — ${task.sha.slice(0, 8)} is on ${CORE_REPO} main`)
        else {
          const attributed = await attributedApi(board, task, name)
          await attributed.comment(task, `${LIVE_REPORT_PREFIX} astrid-core main: \`${task.sha.slice(0, 8)}\` is an ${CORE_REPO} commit, so production never serves it. The work has landed there. Moving to Testing.`)
          await attributed.moveToTesting(task)
          log(`  moved ${name} to Testing — ${task.sha.slice(0, 8)} is on ${CORE_REPO} main`)
        }
        foreign.push(name)
        continue
      }
    }
    // ADEV-1362: its PR is open at that commit, on a branch name nothing here can land. The same
    // grace as unlanded work, so a session still finishing its own handoff is not interrupted.
    const refused = task.identifier ? refusedBranchPr(task.sha, markerPullRequests().openPrs ?? [], {
      identifier: task.identifier,
      landsFor: awaiting.flatMap(other => other.identifier &&
        (other.sha.startsWith(task.sha) || task.sha.startsWith(other.sha)) ? [other.identifier] : []),
    }) : null
    if (refused?.headRefOid && task.identifier && unlandedIsDue({ ...task, handoffAt: task.handoffAt ?? 0, now: Date.now() })) {
      const reason = refusedBranchReason(refused.headRefName, task.identifier)
      if (!options.dryRun) {
        const attributed = await attributedApi(board, task, name)
        // Comment first, as in sendBackForRework: it ends the handoff.
        await attributed.comment(task, handbackComment({
          number: refused.number, branch: refused.headRefName, headSha: refused.headRefOid, reason,
        }))
        await attributed.setStatus(task, 'ready')
      }
      log(`  ${options.dryRun ? 'would send' : 'sent'} ${name} back to Ready — #${refused.number}: ${reason}`)
      sentBack.push(name)
      continue
    }
    if (task.unlanded && notCore && unlandedIsDue({ ...task, handoffAt: task.handoffAt ?? 0, now: Date.now() })) {
      const pr = task.unlanded
      if (!options.dryRun) {
        const attributed = await attributedApi(board, task, name)
        // Comment first, as in sendBackForRework: it ends the handoff.
        await attributed.comment(task, unlandedMarkerComment({
          sha: task.sha, pr, identifier: task.identifier, recoveryBranch: recoveryBranchHolding(task.sha),
        }))
        await attributed.setStatus(task, 'ready')
      }
      log(`  ${options.dryRun ? 'would send' : 'sent'} ${name} back to Ready — ${task.sha.slice(0, 8)} missed #${pr.number} and is on no open PR`)
      sentBack.push(name)
      continue
    }
    log(`  ${name} awaits its deploy: production does not serve ${task.sha.slice(0, 8)} yet`)
  }

  // ADEV-783: report once and leave the task in Testing; a person moves it to Done.
  const reported: string[] = []
  for (const task of done.filter(t => !t.reported)) {
    const name = task.identifier ?? task.id
    if (options.dryRun) {
      log(`  would report ${name} live — production serves ${task.sha.slice(0, 8)}`)
      reported.push(name)
      continue
    }
    const attributed = await attributedApi(board, task, name)
    await attributed.comment(task, deployedCompletionComment({ sha: task.sha, servingSha: serving ?? '' }))
    // Normally already in Testing (moveLandedToTesting ran first); this also covers a hand merge.
    await attributed.moveToTesting(task)
    log(`  reported ${name} live — production serves ${task.sha.slice(0, 8)}`)
    reported.push(name)
  }
  return reported
}

/** The API signed as the agent whose handoff this task is. */
async function attributedApi(
  board: { token: string; auth: Record<string, string>; finished: BoardTask[] },
  task: { id: string },
  name: string,
): Promise<SweepApi> {
  const original = board.finished.find(row => row.id === task.id)
  const signer = await signerOf(original?.assignee?.email, board.token)
  if (!signer) throw new Error(`Awaiting-deploy task ${name} has no agent assignee; refusing incorrect attribution`)
  return new SweepApi(board.auth, options.dryRun, (...args) => log(args.join(' ')), signer.authorId)
}

/**
 * ADEV-783: the same rule on every board. A task is in Doing while its PR waits to land, and moves
 * to Testing once its handed-off commit is on `main`, whoever merged it. Tasks waiting on it wake.
 * Best effort: a failure leaves the task for the next tick.
 */
async function moveLandedToTesting(listId: string): Promise<string[]> {
  const board = await readAwaitingDeploy(listId)
  if (!board) return []
  const moved: string[] = []
  for (const task of board.awaiting) {
    if ((task.statusRole ?? '').trim().toLowerCase() === 'testing') continue
    // An unknown commit (not fetched, squash-merged away) is "not yet", never "yes".
    if (!succeeds('git', ['merge-base', '--is-ancestor', task.sha, 'origin/main'], 30_000)) continue
    const name = task.identifier ?? task.id
    if (options.dryRun) {
      log(`  would move ${name} to Testing — ${task.sha.slice(0, 8)} is on main`)
      moved.push(name)
      continue
    }
    try {
      const attributed = await attributedApi(board, task, name)
      await attributed.moveToTesting(task)
      log(`  moved ${name} to Testing — ${task.sha.slice(0, 8)} is on main`)
      moved.push(name)
    } catch (error) {
      log(`  ⚠️  could not move ${name} to Testing: ${(error as Error).message.split('\n')[0]}`)
    }
  }
  return moved
}

/** An open web PR with the board task its branch names, as read for the handoff check (ADEV-1399). */
type WebPullRequest = PullRequestSummary & {
  handoff?: { task: CloudHandoffTask & { id: string }; comments: CloudHandoffComment[] }
}

/**
 * ADEV-1399: did the security review pass this head but rate it high risk? Asked only when that
 * check is red. Unreadable twice is "no", so the PR is judged on its red check, as before.
 */
function readRatedHighRisk(pr: PullRequestSummary, checks: PullRequestSummary['checks']): boolean {
  const red = checks?.some(check =>
    check.name === SECURITY_REVIEW_CHECK && check.workflow === SECURITY_REVIEW_WORKFLOW && check.bucket === 'fail')
  if (!red || !pr.headRefOid) return false
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const { comments } = JSON.parse(run('gh', ['pr', 'view', String(pr.number), '--json', 'comments'])) as {
        comments: Parameters<typeof ratedHighRisk>[0]
      }
      return ratedHighRisk(comments, pr.headRefOid)
    } catch (error) {
      log(`  ⚠️  #${pr.number}: its security review could not be read: ${(error as Error).message.split('\n')[0]}`)
    }
  }
  return false
}

/**
 * The board task a PR's branch names, with its comments. ADEV-1484: a refused read answers with the
 * reason instead of throwing, on every path. Without the task there is no handoff, so that PR is
 * held, but one deleted task or mistyped key must not stop every other PR from landing.
 */
async function readHandoffTask(identifier: string, auth: Record<string, string>): Promise<
  | { task: CloudHandoffTask & { id: string }; comments: CloudHandoffComment[]; unread?: undefined }
  | { unread: string }
> {
  const response = await fetch(`${API}/api/v1/tasks/${encodeURIComponent(identifier)}`, { headers: auth })
  if (!response.ok) return { unread: `task ${identifier} could not be read (HTTP ${response.status})` }
  const body = await response.json()
  const task = body.task ?? body
  const commentsResponse = await fetch(`${API}/api/v1/tasks/${task.id}/comments`, { headers: auth })
  if (!commentsResponse.ok) return { unread: `the comments of task ${identifier} could not be read (HTTP ${commentsResponse.status})` }
  return { task, comments: (await commentsResponse.json()).comments ?? [] }
}

/**
 * Open PRs, each with its checks, as the decision functions want them.
 *
 * Checks are fetched only for the PRs that could possibly be landed — one `gh
 * pr checks` call per PR, and this repo routinely has twenty open. The rest are
 * returned as listed; `landablePullRequests` rejects them on the branch name or
 * the missing runner marker, before any check matters.
 */
async function openPullRequests(): Promise<WebPullRequest[]> {
  const listed = JSON.parse(
    run('gh', [
      'pr',
      'list',
      '--state',
      'open',
      '--limit',
      '60',
      '--json',
      'number,url,headRefName,headRefOid,baseRefName,title,body,isDraft,mergeable,mergeStateStatus,files',
    ]),
  ) as WebPullRequest[]

  const isCandidate = (pr: PullRequestSummary) =>
    carriesTaskId(pr.headRefName) &&
    (options.includeHandOpened || pr.headRefName.startsWith('agent/'))

  let token: string | undefined
  for (const pr of listed.filter(pr => isCandidate(pr) && pr.headRefName.startsWith('agent/'))) {
    if (!options.listId || !pr.headRefOid) continue
    token ??= (await astridAuth()).token
    const identifier = taskIdsInBranch(pr.headRefName)[0]
    if (!identifier) continue
    const auth = { 'X-OAuth-Token': token }
    const read = await readHandoffTask(identifier, auth)
    if (read.unread !== undefined) {
      pr.cloudHandoffValid = false
      pr.cloudHandoffWhy = read.unread
      continue
    }
    const { task, comments } = read
    await returnApprovedTask(task, comments, auth, options.dryRun, pr.number, pr.headRefOid, pr.files, canMergeWorkflows)
    pr.cloudHandoffValid = cloudHandoffEligible({
      branch: pr.headRefName, headSha: pr.headRefOid, task,
      listId: options.listId, comments,
      ownAgents: await ownAgents(token),
      movedOnlyByMainMerge: (marked, head) => movedOnlyByMainMerge(args => run('git', args), marked, head),
    })
    pr.cloudHandoffWhy = cloudHandoffHoldReason({ headSha: pr.headRefOid, comments })
    pr.personApproved = personApprovedMerge({ prNumber: pr.number, headSha: pr.headRefOid, task, comments })
    pr.mergeCardForHead = mergeCardForHead({ prNumber: pr.number, headSha: pr.headRefOid, task, comments })
    pr.handoffCurrent = isAwaitingDeploy(comments)
    pr.handoffTask = { id: task.id, identifier: task.identifier, assigneeEmail: task.assignee?.email }
    pr.handoff = { task, comments }
  }

  return listed.map(pr => {
    if (!isCandidate(pr)) return pr

    // A fresh `UNKNOWN` resolves once GitHub computes mergeability, and asking
    // for the single PR is what triggers that. One retry, then leave it for the
    // next tick rather than treating "not computed" as "not mergeable".
    let resolved = pr
    if (pr.mergeable === 'UNKNOWN') {
      try {
        const again = JSON.parse(
          run('gh', ['pr', 'view', String(pr.number), '--json', 'mergeable,mergeStateStatus']),
        ) as { mergeable?: string; mergeStateStatus?: string }
        resolved = { ...pr, ...again }
      } catch {
        // Leave it as UNKNOWN; the decision function treats that as a wait.
      }
    }

    // ADEV-1155: a workflow change merges with the lander token, so read its state with that token.
    resolved = rereadForMerger(resolved, canMergeWorkflows && changesWorkflowFiles(pr.files).length > 0, () =>
      JSON.parse(run('gh', ['pr', 'view', String(pr.number), '--json', 'mergeable,mergeStateStatus,reviewDecision'], 120_000, mergeEnv(pr.files))))

    const patches = needsWorkflowPatches(pr.files) ? readPatches(args => run('gh', args), '{owner}/{repo}', pr.number) : undefined
    const checks = readPrChecks(args => run('gh', args), [String(pr.number)])
    // ADEV-773: a check red on main too is not this PR's fault; it is held, not sent back.
    const redOnBase = readBaseRedChecks(args => run('gh', args), checks)
    const note = baseRedNote({ number: pr.number, headRefName: pr.headRefName, checks, redOnBase })
    if (note) log(`  #${pr.number}: ${note}`)
    return { ...resolved, patches, checks, redOnBase, reviewRatedHighRisk: readRatedHighRisk(pr, checks) }
  })
}

/** `gh` against the core repo, with its own token when the ship job holds one (AWTD-1682). */
function ghCore(args: string[]): string {
  const token = process.env.ASTRID_CORE_GH_TOKEN
  return execFileSync('gh', args, {
    cwd: options.repo,
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, ...(token ? { GH_TOKEN: token } : {}) },
  }).toString()
}

/**
 * `gh` against a sibling repo (ADEV-482), with the ship job's sibling token when it holds one. That
 * token is scoped to astrid-core, astrid-ios, astrid-windows and astrid-android (agent-ship.yml).
 */
function ghSibling(args: string[]): string {
  const token = process.env.ASTRID_SIBLING_GH_TOKEN
  return execFileSync('gh', args, {
    cwd: options.repo,
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, ...(token ? { GH_TOKEN: token } : {}) },
  }).toString()
}

let astridClient: ReturnType<typeof scriptClient> | null = null

/** One login per process (ADEV-1425): the client keeps its token and renews it before it expires. */
async function astridAuth(): Promise<{ token: string; auth: Record<string, string> }> {
  astridClient ??= scriptClient({
    clientId: process.env.ASTRID_OAUTH_CLIENT_ID ?? '',
    clientSecret: process.env.ASTRID_OAUTH_CLIENT_SECRET ?? '',
    origin: API,
  })
  const token = await astridClient.accessToken()
  return { token, auth: { 'X-OAuth-Token': token } }
}

/**
 * ADEV-1131: the send-back comment. A reason waiting cannot clear (stuckHandoffKind) gets its own
 * words, and a marker naming a commit the PR never got names the recovery branch holding it.
 */
function handbackComment(input: { number: number; branch: string; headSha: string; reason: string; repo?: string }): string {
  if (!stuckHandoffKind(input.reason)) return reworkComment(input)
  const marked = markedShaIn(input.reason)
  return stuckHandoffComment({ ...input, why: input.reason, recoveryBranch: marked ? recoveryBranchHolding(marked) : null })
}

/**
 * ADEV-200: finished agent work whose PR cannot land (it conflicts with main, or its checks
 * finished red) goes back to its agent: a comment naming the PR, branch, head and reason,
 * then Doing → Ready with the assignee kept. Before this, such a PR was held back on every
 * tick while its task sat in Doing, where neither the queue nor the stale sweep looks.
 * Returns the tasks sent back. Best effort, per task.
 */
async function sendBackForRework(prs: PullRequestSummary[], otherReasons: Map<number, string>): Promise<string[]> {
  let mergedPrs: MergedPullRequest[] | null = null
  // ADEV-1273: a marker that another PR of the task answers for says nothing about this one.
  const anothersMarker = (pr: PullRequestSummary) => {
    const marked = markedShaIn(pr.cloudHandoffWhy)
    if (!marked || !pr.headRefOid) return false
    mergedPrs ??= readMergedPullRequests()
    const another = markerOfAnotherPr({ marked, identifier: pr.handoffTask?.identifier, number: pr.number,
      headSha: pr.headRefOid, openPrs: prs, mergedPrs, contains: isAncestor })
    if (another) log(`  #${pr.number}: ${marked.slice(0, 8)} is not this PR's handoff — its task is not sent back over it`)
    return another
  }
  const due = prs.flatMap(pr => {
    // ADEV-1131: a hold that waiting cannot clear (the marker names another commit) goes back too.
    const stuck = pr.cloudHandoffValid !== true && pr.handoffCurrent === true && !pr.isDraft &&
      pr.headRefName.startsWith('agent/') && stuckHandoffKind(pr.cloudHandoffWhy) && !anothersMarker(pr)
      ? pr.cloudHandoffWhy ?? null : null
    const reason = reworkReason(pr) ?? otherReasons.get(pr.number) ?? stuck
    return reason && pr.handoffTask ? [{ pr, reason, task: pr.handoffTask }] : []
  })
  if (!due.length) return []

  const sent: string[] = []
  let session: { token: string; auth: Record<string, string> } | null = null
  for (const { pr, reason, task } of due) {
    const name = task.identifier ?? task.id
    if (options.dryRun) {
      log(`  would send ${name} back to Ready — #${pr.number}: ${reason}`)
      sent.push(name)
      continue
    }
    session ??= await astridAuth()
    const signer = await signerOf(task.assigneeEmail, session.token)
    if (!signer) {
      log(`  ⚠️  not sending ${name} back: it has no agent assignee`)
      continue
    }
    const api = new SweepApi(session.auth, false, (...args) => log(args.join(' ')), signer.authorId)
    // Comment first: it supersedes the AWAITING-DEPLOY marker, and a task that moved with
    // no word on why is the worse failure.
    await api.comment(task, handbackComment({ number: pr.number, branch: pr.headRefName, headSha: pr.headRefOid!, reason }))
    await api.setStatus(task, 'ready')
    log(`  sent ${name} back to Ready — #${pr.number}: ${reason}`)
    sent.push(name)
  }
  return sent
}

/**
 * ADEV-1362: mark a finished draft ready for review. Updates `pr` in place, with its mergeability
 * unknown so the next pass judges it afresh. Returns why GitHub refused, for the send-back, or null.
 */
function readyDraft(pr: PullRequestSummary, name: string, gh: (args: string[]) => string, repo?: string): string | null {
  if (options.dryRun) {
    if (pr.isDraft && pr.cloudHandoffValid && pr.handoffCurrent) log(`  would mark ${name} ready for review: its handoff is current`)
    return null
  }
  const settled = settleDraft({ pr, gh, repo })
  if (settled?.state === 'held') log(`  ${name} stays a draft — ${settled.why}`)
  if (settled?.state === 'ready') {
    log(`  marked ${name} ready for review: its handoff is current`)
    pr.isDraft = false
    pr.mergeable = 'UNKNOWN'
  }
  return settled?.state === 'refused' ? settled.reason : null
}

/**
 * ADEV-1362: post the merge card, signed by the task's agent, then hand the task to the board's
 * owner. Card first: the owner must never hold a task with nothing on it to answer.
 */
async function askOwner(
  ref: string,
  task: CloudHandoffTask & { id: string },
  card: MergeCardDue,
  token: string,
  auth: Record<string, string>,
): Promise<void> {
  const name = task.identifier ?? task.id
  if (options.dryRun) {
    log(`  would ask the board's owner to approve ${ref} on ${name}`)
    return
  }
  const authorId = (await signerOf(task.assignee?.email, token))?.authorId ?? null
  if (!authorId) {
    // Only an agent's card counts (personApprovedMerge), so never sign it as anybody else.
    log(`  ⚠️  not asking about ${ref}: ${name}'s agent could not be resolved`)
    return
  }
  const api = new SweepApi(auth, false, (...args) => log(args.join(' ')), authorId)
  if (card.comment && !(await api.comment(task, card.comment))) return
  const handed = card.handover ? await api.handOver(task, card.handover) : false
  log(`  ${ref} waits for the owner's answer on ${name}${handed ? ', now theirs in Ready' : ''}`)
}

/** ADEV-741: send a conflicted or red core handoff back to Ready, comment first. True when sent. */
async function sendBackCore(input: {
  repo: string
  pr: CorePullRequest
  reason: string
  task: { id: string; identifier?: string | null; assignee?: { email?: string | null } | null }
}): Promise<boolean> {
  const { repo, pr, reason, task } = input
  const name = task.identifier ?? task.id
  if (options.dryRun) {
    log(`  would send ${name} back to Ready — ${repo}#${pr.number}: ${reason}`)
    return true
  }
  const session = await astridAuth()
  const signer = await signerOf(task.assignee?.email, session.token)
  if (!signer) {
    log(`  ⚠️  not sending ${name} back: it has no agent assignee`)
    return false
  }
  const api = new SweepApi(session.auth, false, (...args) => log(args.join(' ')), signer.authorId)
  const target = { id: task.id, identifier: task.identifier }
  await api.comment(target, handbackComment({ number: pr.number, branch: pr.headRefName, headSha: pr.headRefOid!, reason, repo }))
  await api.setStatus(target, 'ready')
  log(`  sent ${name} back to Ready — ${repo}#${pr.number}: ${reason}`)
  return true
}

interface CoreTick {
  landed: string[]
  skipped: Array<{ ref: string; why: string }>
  completed: string[]
  /** Green and eligible, but past the one-per-tick cap. */
  deferred: number
  /** Eligible handoffs whose CI is still running (ADEV-265). */
  waiting: number
}

/**
 * Land the eligible astrid-core handoffs, then complete every core task whose PR merged
 * (AWTD-1682). Same one-at-a-time cap as web: core merges deploy nothing, but one a tick
 * keeps each one reviewable.
 */
async function landAndCompleteCore(
  repo: string,
  listIds: string[],
  gh: (args: string[]) => string = ghCore,
  tokenVar = 'ASTRID_CORE_GH_TOKEN',
): Promise<CoreTick> {
  const ref = (n: number) => `${repo}#${n}`
  const result: CoreTick = { landed: [], skipped: [], completed: [], deferred: 0, waiting: 0 }
  const { token, auth } = await astridAuth()
  const own = await ownAgents(token)
  const repoToken = process.env[tokenVar]
  // ADEV-1482: this job has no checkout of `repo`, so the commits are fetched to be asked about.
  const movedByMain = siblingMainMerge({
    repo,
    log,
    git: (args, cwd, env) => execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 120_000,
      env: { ...process.env, ...(repoToken ? { GH_TOKEN: repoToken } : {}), ...env },
    }),
  })

  const listed = JSON.parse(gh(['pr', 'list', '--repo', repo, '--state', 'open', '--limit', '60', '--json',
    'number,headRefName,headRefOid,baseRefName,title,isDraft,mergeable,mergeStateStatus,files,isCrossRepository'])) as CorePullRequest[]
  const prs: CorePullRequest[] = []
  const coreRework: Array<{ pr: CorePullRequest; reason: string; task: { id: string; identifier?: string | null; assignee?: { email?: string | null } | null } }> = []
  // ADEV-1362: live handoffs that may need the owner's tap, decided once their patches are read.
  const cardCandidates: Array<{ pr: CorePullRequest; task: CloudHandoffTask & { id: string }; comments: CloudHandoffComment[] }> = []
  type BoardTask = {
    id: string; identifier?: string | null; statusRole?: string | null; completed?: boolean; commentStamp?: string | null
    assignee?: { id?: string; email?: string | null } | null; lists?: Array<{ id: string; ownerId?: string | null }> }
  // ADEV-686: a sibling repo's handoffs may sit on its own board or the Web board; read each once.
  const readBoardTasks = async (): Promise<BoardTask[]> => {
    const byId = new Map<string, BoardTask>()
    for (const boardId of new Set(listIds)) {
      const boardResponse = await fetch(boardTasksUrl({ boardId, limit: 500, commentStamps: true }), { headers: auth })
      if (!boardResponse.ok) {
        log(`  ⚠️  awaiting-merge check skipped for board ${boardId}: board read failed with HTTP ${boardResponse.status}`)
        continue
      }
      const boardBody = (await boardResponse.json()) as { tasks?: unknown } | unknown[]
      const tasks = ((Array.isArray(boardBody) ? boardBody : (boardBody as { tasks?: unknown }).tasks) ?? []) as BoardTask[]
      for (const task of tasks) if (!byId.has(task.id)) byId.set(task.id, task)
    }
    return [...byId.values()]
  }
  // ADEV-537: Doing and Testing, plus a Ready task with an assignee, which may be an owner
  // holding it while they merge a PR the bot cannot land (awaitingMergeCompletionLane decides).
  const inMergeLane = (task: BoardTask) =>
    isAwaitingDeployLane(task) || (!task.completed && (task.statusRole ?? '').trim().toLowerCase() === 'ready' && Boolean(task.assignee))
  // ADEV-812: which board task holds each PR's AWAITING-MERGE, read only when a PR is held, so the
  // hold can say "branch names ADEV-696, the handoff is on ADEV-797" rather than a generic line.
  let holdersRead: Promise<MergeHandoffHolder[]> | null = null
  const holders = () => holdersRead ??= (async () => {
    try {
      const lane = (await readBoardTasks()).filter(inMergeLane)
      const reader = laneReader(auth)
      const withComments = []
      for (const task of lane) {
        const comments = (await reader.comments(task)) as CloudHandoffComment[]
        withComments.push({ task, comments, current: isAwaitingDeployLane(task) && isAwaitingMerge(comments) })
      }
      return mergeHandoffHolders(repo, withComments)
    } catch (error) {
      log(`  ⚠️  hold reasons unavailable: ${(error as Error).message.split('\n')[0]}`)
      return []
    }
  })()
  // ADEV-1131: a branch that names another task than the one holding its handoff can never land.
  // The holder is told once: the send-back comment supersedes its AWAITING-MERGE marker.
  const queueStuckHolder = (pr: CorePullRequest, why: string | null, heldBy: MergeHandoffHolder[]) => {
    const holder = stuckHolderFor({ repo, number: pr.number, why, holders: heldBy })
    if (!holder || coreRework.some(row => row.task.id === holder.id)) return
    coreRework.push({ pr, reason: why!, task: { id: holder.id, identifier: holder.identifier, assignee: holder.assignee } })
  }
  const contains = remoteContains(gh, repo)
  for (const pr of listed) {
    const identifier = AGENT_BRANCH.exec(pr.headRefName)?.[2]
    if (!identifier || pr.baseRefName !== 'main') {
      // ADEV-812: an agent-looking branch the bot cannot read (a uuid prefix) says what is wrong with it.
      // ADEV-1362: so does any other branch name on a PR a board task hands off (`fix/adev-1346-…`).
      if (!routineCorePullRequest(pr) && !pr.isCrossRepository) {
        const heldBy = await holders()
        if (pr.headRefName.startsWith('agent/') || heldBy.some(h => h.number === pr.number)) {
          pr.cloudHandoffWhy = coreHandoffHoldReason({ repo, pr, listId: listIds, holders: heldBy })
          queueStuckHolder(pr, pr.cloudHandoffWhy, heldBy)
        }
      }
      // ADEV-482: a fixtures-only or CONSUMERS-only PR needs its checks read like a handoff's.
      // Only on astrid-core: another repo's non-agent PR is never landed from here.
      if (repo.toLowerCase() !== CORE_REPO.toLowerCase()) {
        const detail = pr.cloudHandoffWhy ? `: ${pr.cloudHandoffWhy}` : ''
        const why = `not an agent handoff into main (${pr.headRefName})${detail}`
        // ADEV-1483: said here, because the closing report leaves this reason out.
        log(`  ${ref(pr.number)} held back — ${why}`)
        result.skipped.push({ ref: ref(pr.number), why })
        continue
      }
      if (routineCorePullRequest(pr)) {
        let routine: CorePullRequest = pr
        if (pr.mergeable === 'UNKNOWN') {
          try {
            routine = { ...routine, ...JSON.parse(gh(['pr', 'view', String(pr.number), '--repo', repo,
              '--json', 'mergeable,mergeStateStatus'])) }
          } catch {
            // Still UNKNOWN: the decision treats that as a wait.
          }
        }
        routine.checks = readPrChecks(gh, [String(pr.number), '--repo', repo])
        prs.push(routine)
      } else prs.push(pr)
      continue
    }
    const read = await readHandoffTask(identifier, auth)
    if (read.unread !== undefined) {
      result.skipped.push({ ref: ref(pr.number), why: read.unread })
      continue
    }
    const { task, comments } = read
    // ADEV-266: an open handoff whose assignee went missing goes back to the agent that wrote it.
    const branchAgent = branchMailbox(AGENT_BRANCH.exec(pr.headRefName)?.[1] ?? '')
    if (branchAgent && !options.dryRun && !task.assignee?.id && isAwaitingDeployLane(task)) {
      const sharedId = await resolveAgentAuthorId({ mailbox: branchAgent, accessToken: token, warn: log })
      const author = orphanedHandoffAuthor({ task, comments, candidates: [
        ...(sharedId ? [{ id: sharedId, email: agentEmail(branchAgent) }] : []),
        ...own.filter(agent => mayLandFrom({ email: agent.email, mailbox: branchAgent, lists: task.lists, boardIds: listIds, own })),
      ] })
      if (author) {
        const put = await fetch(`${API}/api/v1/tasks/${task.id}`, {
          method: 'PUT',
          headers: { ...auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({ assigneeId: author.id, aiAgentId: author.id }),
        })
        log(`  ${task.identifier ?? task.id} had lost its assignee; reassigned to ${author.email} (HTTP ${put.status})`)
        if (put.ok) task.assignee = { id: author.id, email: author.email }
      }
    }
    await returnApprovedTask(task, comments, auth, options.dryRun, pr.number, pr.headRefOid ?? '', pr.files,
      canMergeWorkflows && repo.toLowerCase() === CORE_REPO.toLowerCase())
    const evidence = { repo, pr, listId: listIds, task, comments, ownAgents: own, movedOnlyByMainMerge: movedByMain }
    const valid = coreHandoffEligible(evidence)
    let heldWhy: string | null = null
    if (!valid) {
      const heldBy = await holders()
      heldWhy = coreHandoffHoldReason({ ...evidence, holders: heldBy })
      queueStuckHolder(pr, heldWhy, heldBy)
      // ADEV-1481: a marker naming another commit is never cleared by waiting, as on web (ADEV-1131).
      const stale = staleCoreHandoff({
        pr, why: heldWhy, current: isAwaitingMerge(comments), identifier: task.identifier, openPrs: listed,
        contains, mainMergeUnknown: movedByMain.unknown,
      })
      if (stale.why) log(`  ${ref(pr.number)}: ${stale.why}`)
      if (stale.sendBack && !coreRework.some(row => row.task.id === task.id)) coreRework.push({ pr, reason: stale.sendBack, task })
    }
    // ADEV-520: the owner's tap on a merge card lifts a core PR's "a person decides" hold too.
    let resolved: CorePullRequest = {
      ...pr, cloudHandoffValid: valid,
      cloudHandoffWhy: heldWhy,
      personApproved: personApprovedMerge({ prNumber: pr.number, headSha: pr.headRefOid ?? '', task, comments }),
    }
    if (valid) {
      if (pr.mergeable === 'UNKNOWN') {
        try {
          resolved = { ...resolved, ...JSON.parse(gh(['pr', 'view', String(pr.number), '--repo', repo,
            '--json', 'mergeable,mergeStateStatus'])) }
        } catch {
          // Still UNKNOWN: the decision treats that as a wait.
        }
      }
      // ADEV-1155: core's workflow PRs merge with the lander token; read their state with it too.
      const landerRead = canMergeWorkflows && repo.toLowerCase() === CORE_REPO.toLowerCase() && changesWorkflowFiles(pr.files).length > 0
      resolved = rereadForMerger(resolved, landerRead, () => JSON.parse(execFileSync('gh',
        ['pr', 'view', String(pr.number), '--repo', repo, '--json', 'mergeable,mergeStateStatus,reviewDecision'],
        { cwd: options.repo, encoding: 'utf8', timeout: 120_000, env: mergeEnv(pr.files) })))
      resolved.checks = readPrChecks(gh, [String(pr.number), '--repo', repo])
      resolved.checks = markAwaitingRerun(gh, [String(pr.number), '--repo', repo], resolved.checks)
      resolved.redOnBase = readBaseRedChecks(gh, resolved.checks, repo)
      const baseNote = baseRedNote(resolved)
      if (baseNote) log(`  ${ref(pr.number)}: ${baseNote}`)
      // ADEV-741: a live core handoff that cannot land goes back to its agent, as a web PR does.
      const current = isAwaitingMerge(comments)
      resolved.handoffCurrent = current
      // Without this repo's token `gh pr ready` can only fail, which is no reason to send work back.
      const refused = process.env[tokenVar] || options.dryRun ? readyDraft(resolved, ref(pr.number), gh, repo) : null
      const reason = coreReworkReason(resolved, { valid, current }) ?? refused
      if (reason) coreRework.push({ pr: resolved, reason, task })
      else cardCandidates.push({ pr: resolved, task, comments })
    }
    prs.push(resolved)
  }

  for (const { pr, reason, task } of coreRework) {
    try {
      const sent = await sendBackCore({ repo, pr, reason, task })
      if (sent) result.skipped.push({ ref: ref(pr.number), why: `sent back to its agent: ${reason}` })
    } catch (error) {
      log(`  ⚠️  ${ref(pr.number)} rework handback failed: ${(error as Error).message.split('\n')[0]}`)
    }
  }

  for (const pr of prs) {
    if (needsWorkflowPatches(pr.files)) pr.patches = readPatches(gh, repo, pr.number)
  }
  // Only astrid-core is in the lander token's scope; a sibling repo's workflow PR keeps its hold.
  const coreLander = canMergeWorkflows && repo.toLowerCase() === CORE_REPO.toLowerCase()
  for (const { pr, task, comments } of cardCandidates) {
    const card = mergeCardDue({ repo, pr, current: pr.handoffCurrent === true, task, comments, canMergeWorkflows: coreLander })
    if (!card) continue
    try {
      await askOwner(ref(pr.number), task, card, token, auth)
    } catch (error) {
      log(`  ⚠️  ${ref(pr.number)} merge card failed: ${(error as Error).message.split('\n')[0]}`)
    }
  }
  const { land, skipped } = landableCorePullRequests(prs, { canMergeWorkflows: coreLander })
  result.waiting = waitingOnChecks(prs, skipped).length
  for (const skip of skipped) {
    log(`  ${ref(skip.number)} held back — ${skip.why}`)
    result.skipped.push({ ref: ref(skip.number), why: skip.why })
  }
  const take = land.slice(0, Math.max(0, options.maxLand))
  result.deferred = land.length - take.length
  for (const pr of land.slice(take.length)) log(`  ${ref(pr.number)} is green too — left for the next tick`)
  for (const pr of take) {
    if (options.dryRun) {
      log(`  would land ${ref(pr.number)} (${pr.headRefName})`)
      result.landed.push(ref(pr.number))
      continue
    }
    if (!process.env[tokenVar]) {
      const why = `eligible, but this job holds no token that can merge on ${repo} (${tokenVar})`
      log(`  ⚠️  ${ref(pr.number)} — ${why}`)
      result.skipped.push({ ref: ref(pr.number), why })
      continue
    }
    try {
      if (!pr.headRefOid) throw new Error('PR head SHA was not captured with its checks')
      const landerEnv = coreLander ? mergeEnv(pr.files) : undefined
      if (landerEnv) {
        execFileSync('gh', ['pr', 'merge', String(pr.number), '--repo', repo, '--merge', '--match-head-commit', pr.headRefOid],
          { cwd: options.repo, encoding: 'utf8', timeout: 120_000, env: landerEnv })
      } else {
        gh(['pr', 'merge', String(pr.number), '--repo', repo, '--merge', '--match-head-commit', pr.headRefOid])
      }
      log(`  landed ${ref(pr.number)} (${pr.headRefName})`)
      result.landed.push(ref(pr.number))
    } catch (error) {
      let state: string | undefined
      try {
        state = (JSON.parse(gh(['pr', 'view', String(pr.number), '--repo', repo, '--json', 'state'])) as { state?: string }).state
      } catch {
        state = undefined
      }
      if (landedDespiteError(state)) {
        log(`  landed ${ref(pr.number)} (${pr.headRefName}) — gh reported an error after merging`)
        result.landed.push(ref(pr.number))
      } else {
        const why = `could not land: ${(error as Error).message.split('\n')[0]}`
        log(`  ⚠️  ${ref(pr.number)} ${why}`)
        result.skipped.push({ ref: ref(pr.number), why })
      }
    }
  }

  // Completion: every core handoff on the board whose PR has merged, this tick or by hand. Read
  // afresh, after landing and any reassignment above, never from the hold-reason read.
  const lane = (await readBoardTasks()).filter(inMergeLane)
  const api = laneReader(auth)
  const awaiting: AwaitingMergeTask[] = []
  // ADEV-548: who completes each task. An owner-held task's assignee is the owner, so it is signed
  // as the agent whose AWAITING-MERGE marker it is, under that marker's own authorId (coreCompletionSigner).
  const signers = new Map<string, ReturnType<typeof coreCompletionSigner>>()
  for (const task of lane) {
    const comments = (await api.comments(task)) as CloudHandoffComment[]
    if (!isAwaitingMerge(comments)) continue
    let detail: typeof task | undefined = task
    if (!isAwaitingDeployLane(task)) {
      // The board listing may omit the owner fields, so read the task itself before deciding.
      const full = await fetch(`${API}/api/v1/tasks/${task.id}`, { headers: auth })
      detail = full.ok ? ((await full.json()) as { task?: typeof task }).task : undefined
      if (!detail || !awaitingMergeCompletionLane(detail, comments)) continue
    }
    const handoff = latestHandoff(comments)
    if (handoff?.kind === 'merge' && handoff.repo.toLowerCase() === repo.toLowerCase()) {
      // ADEV-783: reported once; the task then waits in Testing for a person.
      if (reportedSinceHandoff(comments, MERGED_REPORT_PREFIX)) continue
      awaiting.push({ id: task.id, identifier: task.identifier, repo: handoff.repo, number: handoff.number, sha: handoff.sha })
      signers.set(task.id, coreCompletionSigner(detail, comments))
    }
  }
  if (!awaiting.length) return result

  const { done, waiting } = coreTasksMerged({
    awaiting,
    movedOnlyByMainMerge: movedByMain,
    pullRequest: (prRepo, number): CorePullRequestState | null => {
      try {
        return JSON.parse(gh(['pr', 'view', String(number), '--repo', prRepo, '--json', 'state,headRefOid,mergeCommit']))
      } catch {
        return null
      }
    },
  })
  for (const { task, why } of waiting) log(`  ${task.identifier ?? task.id} awaits ${ref(task.number)}: ${why}`)
  for (const task of done) {
    const name = task.identifier ?? task.id
    if (options.dryRun) {
      log(`  would move ${name} to Testing — ${ref(task.number)} merged as ${task.mergeSha.slice(0, 8)}`)
      result.completed.push(name)
      continue
    }
    const completes = signers.get(task.id)
    const signer = await signerOf(completes?.email, token)
    if (!completes || !signer) {
      log(`  ⚠️  ${name} has no agent assignee; refusing to complete it under the wrong name`)
      continue
    }
    const authorId = completes.authorId ?? signer.authorId
    const attributed = new SweepApi(auth, options.dryRun, (...args) => log(args.join(' ')), authorId)
    // Comment first: a task that moved with no word on why is the worse failure.
    await attributed.comment(task, mergedCompletionComment(task))
    // ADEV-783: merged is as live as core gets. The task waits in Testing for a person to complete it.
    if ((await attributed.moveToTesting(task)) !== 'unchanged') {
      log(`  moved ${name} to Testing — ${ref(task.number)} merged as ${task.mergeSha.slice(0, 8)}`)
      result.completed.push(name)
    }
  }
  return result
}

/** The mailbox the runner asks the policy as: it lands and deploys for the Claude loop. */
const POLICY_AGENT = 'claude'

/**
 * ADEV-20: the board's effective orchestration policy, as stored in Astrid. Nothing stored (or the
 * endpoint unreadable) falls back to Astrid's own documented policy, so an outage never loosens it
 * and a fresh install never freezes the loop.
 */
async function readPolicy(listId: string | null): Promise<OrchestrationPolicy> {
  if (!listId) return astridFallbackPolicy()
  try {
    const { auth } = await astridAuth()
    const response = await fetch(`${API}/api/v1/lists/${listId}/orchestration-policy`, { headers: auth })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const body = (await response.json()) as { list?: unknown; project?: unknown; effective?: OrchestrationPolicy }
    if (!body.effective || (body.list == null && body.project == null)) {
      log('  policy: none stored on this board or its project — using the documented Astrid policy')
      return astridFallbackPolicy()
    }
    log('  policy: read from the board')
    return body.effective
  } catch (error) {
    log(`  ⚠️  policy unreadable (${(error as Error).message.split('\n')[0]}) — using the documented Astrid policy`)
    return astridFallbackPolicy()
  }
}

/** ADEV-182: the board's project guardrails, or none when unreadable (a stored policy still applies). */
async function readGuardrails(listId: string | null): Promise<ProjectGuardrail[]> {
  if (!listId) return []
  try {
    const { auth } = await astridAuth()
    const response = await fetch(`${API}/api/v1/lists/${listId}/goals`, { headers: auth })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const body = (await response.json()) as { guardrails?: ProjectGuardrail[] }
    return storedGoalsAndGuardrails({ guardrails: body.guardrails }).guardrails
  } catch (error) {
    log(`  ⚠️  guardrails unreadable (${(error as Error).message.split('\n')[0]}) — enforced guardrails not checked`)
    return []
  }
}

async function main() {
  run('git', ['fetch', 'origin', '--quiet'])

  const policy = await readPolicy(options.listId)
  const guardrails = await readGuardrails(options.listId)
  const mergeHold = policyHold(policy, POLICY_AGENT, 'merge') ?? guardrailHold(guardrails, policy, ['merge'])
  if (mergeHold) log(`  not landing PRs — ${mergeHold}`)

  const open = await openPullRequests()
  const refusedDrafts = new Map<number, string>()
  for (const pr of open) {
    const refused = readyDraft(pr, `#${pr.number}`, args => run('gh', args))
    if (refused) refusedDrafts.set(pr.number, refused)
  }
  const { land: landable, skipped } = landablePullRequests(open, {
    requireRunnerMarker: !options.includeHandOpened,
    only: options.only,
    reviewed: options.reviewed,
    canMergeWorkflows,
  })
  const land = mergeHold ? [] : landable
  for (const skip of skipped) log(`  #${skip.number} held back — ${skip.why}`)
  const waiting = mergeHold ? [] : waitingOnChecks(open, skipped)

  // ADEV-200: a PR that cannot land goes back to its agent instead of being held forever.
  const reworked: string[] = []
  try {
    reworked.push(...await sendBackForRework(open, refusedDrafts))
  } catch (error) {
    log(`  ⚠️  rework handback failed: ${(error as Error).message.split('\n')[0]}`)
  }

  // ADEV-1399: a PR only the owner can clear is asked about on its task, as core's are.
  for (const pr of mergeHold ? [] : open) {
    const card = pr.handoff && webMergeCardDue({ pr, ...pr.handoff, canMergeWorkflows })
    if (!card || !pr.handoff) continue
    try {
      const { token, auth } = await astridAuth()
      await askOwner(`#${pr.number}`, pr.handoff.task, card, token, auth)
    } catch (error) {
      log(`  ⚠️  #${pr.number} merge card failed: ${(error as Error).message.split('\n')[0]}`)
    }
  }

  // ADEV-1502: an unattended tick lands only what passed together on today's main. A session that
  // names its PRs (--pr) lands them at once, which is also the way past a batch check that is broken.
  let batch: BatchPlan<PullRequestSummary> | null = null
  let batchFailed: string | null = null
  if (!options.dryRun && !options.only.length) {
    try {
      const pending = open.filter(pr => waiting.includes(pr.number)).flatMap(pr => pr.headRefOid ?? [])
      batch = planBatch({
        git: args => run('git', args), gh: args => run('gh', args), log, pending,
        ready: land, base: run('git', ['rev-parse', 'origin/main']).trim(),
        pick: prs => landBatch(prs, options.maxLand),
      })
    } catch (error) {
      batchFailed = (error as Error).message.split('\n')[0]
      log(`::error title=Nothing lands::the PRs could not be tested together: ${batchFailed}`)
    }
  }
  const take = batchFailed ? [] : batch?.land ?? landBatch(land, options.maxLand).map(pr => ({ pr, onto: null }))
  const deferred = land.filter(pr => pr !== batch?.blamed?.pr && !take.some(next => next.pr === pr)).map(pr => pr.number)
  if (deferred.length) {
    log(`  ${deferred.length} more green PR(s) left for the next tick: ${deferred.map(n => `#${n}`).join(', ')}`)
  }

  const landed: number[] = []
  for (const { pr, onto } of take) {
    if (options.dryRun) {
      log(`  would land #${pr.number} (${pr.headRefName})`)
      landed.push(pr.number)
      continue
    }
    if (onto && !await mainHasTree(args => run('git', args), onto, () => new Promise(resolve => setTimeout(resolve, 3_000)))) {
      log(`  main is no longer what #${pr.number} was tested on — it is tested again next tick`)
      if (batch) batch.waiting = true
      break
    }
    try {
      // No `--delete-branch`: it merges server-side and then does LOCAL git
      // work, which fails on a dirty tree and makes a successful merge look
      // like a failure (see landedDespiteError). The remote branch is tidied
      // separately, where failing costs nothing.
      if (!pr.headRefOid) throw new Error('PR head SHA was not captured with its checks')
      run('gh', ['pr', 'merge', String(pr.number), '--merge', '--match-head-commit', pr.headRefOid], 120_000, mergeEnv(pr.files))
      log(`  landed #${pr.number} (${pr.headRefName})`)
      landed.push(pr.number)
      deleteRemoteBranch(pr.headRefName)
    } catch (error) {
      // The exit code is not the answer; GitHub is.
      let state: string | undefined
      try {
        state = (
          JSON.parse(run('gh', ['pr', 'view', String(pr.number), '--json', 'state'])) as {
            state?: string
          }
        ).state
      } catch {
        state = undefined
      }
      if (landedDespiteError(state)) {
        log(`  landed #${pr.number} (${pr.headRefName}) — gh reported an error after merging`)
        landed.push(pr.number)
        deleteRemoteBranch(pr.headRefName)
      } else {
        log(`  ⚠️  could not land #${pr.number}: ${(error as Error).message.split('\n')[0]}`)
      }
    }
  }

  // ADEV-1502: only the PR that broke the combination goes back, after the others are in, so its
  // agent finds them on main.
  if (batch?.blamed) {
    try {
      reworked.push(...await sendBackForRework([batch.blamed.pr], new Map([[batch.blamed.pr.number, batch.blamed.reason]])))
    } catch (error) {
      log(`  ⚠️  rework handback failed: ${(error as Error).message.split('\n')[0]}`)
    }
  }
  batch?.finish()

  run('git', ['fetch', 'origin', '--quiet'])

  // What a deploy would ship, as a git question, from the commit production serves
  // (ADEV-405: /api/health, since `origin/prod` sticks when a deploy changes workflows).
  const base = servedBase({
    healthSha: await servingSha(),
    onMain: commit => succeeds('git', ['merge-base', '--is-ancestor', commit, 'origin/main'], 30_000),
  })
  if (base === 'origin/prod') log('  production did not report a commit on main; measuring from origin/prod')
  const unshipped = run('git', ['rev-list', '--count', `${base}..origin/main`]).trim()
  const sha = run('git', ['rev-parse', 'origin/main']).trim()
  const hasSomethingToShip = Number(unshipped) > 0
  log(`  ${unshipped} commit(s) on main that production is not serving`)

  // ADEV-1312: this job's merges start no push workflow, so it starts the npm publishes itself.
  // Before the deploy, because the setup commands a deploy ships name the package version.
  const published = startPackagePublishes({ run: (command, args) => run(command, args), log, sha, dryRun: options.dryRun })

  const pendingNames = pendingMigrations(
    run('git', ['diff', '--name-only', base, 'origin/main', '--', 'prisma/migrations/']),
  )
  if (pendingNames.length) log(`  pending migration(s): ${pendingNames.join(', ')}`)

  // AWTD-1680: the SQL is read from the merged main itself, not the working
  // tree, which may be any branch. Unreadable stays null and holds the deploy.
  const pending: PendingMigration[] = pendingNames.map(name => {
    try {
      return { name, sql: run('git', ['show', `origin/main:${migrationSqlPath(name)}`]) }
    } catch {
      return { name, sql: null }
    }
  })
  const heldByMigration = migrationHold(pending)
  if (pending.length && !heldByMigration) log('  all pending migrations are additive — they ship with this deploy')

  // WHICH GATE LICENSES THIS DEPLOY, and why it is not a local predeploy by
  // default. `deploy-production` is `needs: [quality-gates, database-migration]`
  // and runs only when `quality-gates.outputs.quality-passed == 'true'` (with
  // `skip_tests=false`, which this script always sends). So the workflow gates
  // the exact ref it is about to ship, in a clean checkout, and refuses to
  // deploy a red one — nothing reaches production on a red gate whether or not
  // this script checked first.
  //
  // Running predeploy here as well would cost ~4 minutes a tick to re-answer
  // that, and it would answer it WORSE: predeploy's TypeScript gate reads
  // `.next/types`, which a previous branch's build leaves stale, so it goes red
  // on a tree that is fine (AWTD-1245). Unattended, that false red would block
  // deploys and post a failure nobody is watching for. CI builds from scratch
  // and cannot have it.
  //
  // `--gate` runs it anyway, for an interactive run that wants the answer
  // before spending ten minutes on a pipeline.
  const needsGate = hasSomethingToShip && !heldByMigration
  let predeployGreen = true
  if (needsGate && options.gate && !options.dryRun) {
    // ADEV-341: gate the merged sha in a throwaway worktree, never the cwd's HEAD.
    const plan = gatePlan({ repo: options.repo, sha, worktree: mkdtempSync(join(tmpdir(), 'land-gate-')) })
    log(`  running predeploy on the merged main (${sha.slice(0, 8)}) in ${plan.gate.cwd}…`)
    try {
      rmSync(plan.gate.cwd, { recursive: true, force: true }) // git wants to create the directory
      predeployGreen =
        plan.setup.every(step => succeeds(step.command, step.args, 1_800_000, step.cwd, gateEnv(LAUNCH_ENV))) &&
        succeeds(plan.gate.command, plan.gate.args, 1_800_000, plan.gate.cwd, gateEnv(LAUNCH_ENV))
    } finally {
      succeeds(plan.cleanup.command, plan.cleanup.args, 120_000, plan.cleanup.cwd)
      rmSync(plan.gate.cwd, { recursive: true, force: true })
    }
    log(`  predeploy ${predeployGreen ? 'green' : 'RED'}`)
  } else if (needsGate) {
    log("  gate: the workflow's own quality-gates job (skip_tests=false)")
  }

  let verdict = deployVerdict({
    landedOrAlreadyOnMain: hasSomethingToShip,
    pending,
    predeployGreen,
    policy,
    agent: POLICY_AGENT,
    guardrails,
  })

  let verified = false
  let runUrl: string | undefined
  let runFailed: string[] = []
  let runStillRunning = false

  if (verdict.deploy && !options.dryRun) {
    const previous = JSON.parse(run('gh', ['run', 'list', `--workflow=${WORKFLOW}`, '--commit', sha,
      '--limit', '20', '--json', 'status,conclusion'])) as Array<{ status: string; conclusion: string | null }>
    const hold = automaticDeployHold(previous)
    if (hold) verdict = { deploy: false, code: 4, reason: hold }
  }

  if (verdict.deploy && !options.dryRun) {
    run('gh', [
      'workflow',
      'run',
      WORKFLOW,
      '--ref',
      'main',
      '-f',
      'skip_tests=false',
      '-f',
      'allow_destructive_migrations=false',
      '-f',
      `expected_sha=${sha}`,
    ])
    // The dispatch returns no id, so the run is looked up after it registers.
    await new Promise(resolve => setTimeout(resolve, 12_000))
    const runs = JSON.parse(
      run('gh', [
        'run',
        'list',
        `--workflow=${WORKFLOW}`,
        '--commit',
        sha,
        '--limit',
        '5',
        '--json',
        'databaseId,url,headSha',
      ]),
    ) as Array<{ databaseId: number; url: string; headSha: string }>
    const dispatched = runs[0]
    runUrl = dispatched?.url
    log(`  deploying: ${runUrl ?? '(run id not found)'}`)

    if (dispatched) {
      // Watch to completion. A green early step is not a green pipeline — this
      // rule was once rewritten from a check made 2m40s into ~10 minutes. One
      // `gh run watch` is not enough: it once returned minutes into a run still
      // going (ADEV-268), so poll the run's own status until it completes.
      const runId = String(dispatched.databaseId)
      const deadline = Date.now() + DEPLOY_WATCH_MS
      let outcome: DeployRunOutcome = { state: 'running' }
      while (true) {
        succeeds('gh', ['run', 'watch', runId, '--exit-status'], Math.max(deadline - Date.now(), 1_000))
        try {
          outcome = deployRunOutcome(
            JSON.parse(run('gh', ['run', 'view', runId, '--json', 'status,conclusion,jobs'])) as DeployRunView,
          )
        } catch {
          // Unreadable this time; keep polling until the deadline, then let the health check speak.
        }
        if (outcome.state !== 'running' || Date.now() >= deadline) break
        await new Promise(resolve => setTimeout(resolve, 30_000))
      }
      // "Deployed but unverified", "the gate went red so nothing deployed" and "still
      // running" are different events and must not share a sentence.
      if (outcome.state === 'failed') runFailed = outcome.failed
      if (outcome.state === 'running') runStillRunning = true
    }

    // Then ask production, which is the only answer that counts (AWTD-959).
    const serving = await servingSha()
    const check = deployLanded({ expectedSha: sha, servingSha: serving })
    verified = check.ok
    log(verified ? `  production is serving ${sha.slice(0, 8)}` : `  ⚠️  ${check.reason}`)
    if (runFailed.length) log(`  deploy run failed: ${runFailed.join(', ')}`)
    if (runStillRunning && !verified) log('  deploy run is still running — the next tick verifies it')
  } else if (verdict.deploy) {
    log(`  would deploy ${sha.slice(0, 8)}`)
    verified = true
  } else {
    log(`  not deploying — ${verdict.reason}`)
    // An `ask` posts an approval request; `never` and a destructive-SQL hold keep today's behaviour.
    const wantsCard = verdict.code === 3 && (verdict.approval !== undefined || heldByMigration !== null)
    if (wantsCard && options.listId) {
      try {
        const cards = await postMigrationApprovalCards(options.listId, {
          sha,
          hold: verdict.reason,
          pending,
          action: verdict.approval ?? 'migrate',
        })
        if (cards.length) log(`  approval card on ${cards.join(', ')}`)
      } catch (error) {
        log(`  ⚠️  approval card failed: ${(error as Error).message.split('\n')[0]}`)
      }
    }
  }

  let completedTasks: string[] = []
  if (options.listId) {
    try {
      // ADEV-783: work on main goes to Testing first, then is reported live once production serves it.
      await moveLandedToTesting(options.listId)
      completedTasks = await completeDeployedTasks(options.listId, reworked)
    } catch (error) {
      log(`  ⚠️  awaiting-deploy check failed: ${(error as Error).message.split('\n')[0]}`)
    }
  }

  let core: CoreTick = { landed: [], skipped: [], completed: [], deferred: 0, waiting: 0 }
  if (options.coreRepo && options.listId) {
    try {
      core = await landAndCompleteCore(options.coreRepo, [options.listId])
    } catch (error) {
      log(`  ⚠️  astrid-core landing failed: ${(error as Error).message.split('\n')[0]}`)
    }
  } else if (options.coreRepo) {
    log('  --core-repo needs --list-id: core handoffs are checked against the board')
  }

  // ADEV-482: astrid-android's agent PRs land like core's (an AWAITING-MERGE handoff on its own
  // board), so Jon never merges one on GitHub. Android ships through its own release, so merged is done.
  for (const { repo, listId } of options.mergeRepos) {
    try {
      // ADEV-686: its core-owned tasks are filed on the Web board, so accept that board as well.
      const boards = options.listId ? [listId, options.listId] : [listId]
      const tick = await landAndCompleteCore(repo, boards, ghSibling, 'ASTRID_SIBLING_GH_TOKEN')
      core.landed.push(...tick.landed)
      core.skipped.push(...tick.skipped)
      core.completed.push(...tick.completed)
      core.deferred += tick.deferred
      core.waiting += tick.waiting
    } catch (error) {
      log(`  ⚠️  ${repo} landing failed: ${(error as Error).message.split('\n')[0]}`)
    }
  }

  commentCache.save()

  // AWTD-1701: a web fixture change must not leave astrid-core's copy stale. Best effort, and
  // only with the core token; it opens at most one refresh PR per web commit.
  if (options.coreRepo && !options.dryRun && process.env.ASTRID_CORE_GH_TOKEN) {
    try {
      const out = execFileSync('npx', ['tsx', 'scripts/sync-core-fixtures.ts', '--clone', '--open-pr'], {
        cwd: options.repo,
        encoding: 'utf8',
        timeout: 180_000,
        env: { ...process.env, GH_TOKEN: process.env.ASTRID_CORE_GH_TOKEN },
      })
      log(`  core fixtures: ${out.trim().split('\n').pop()}`)
    } catch (error) {
      log(`  ⚠️  core fixture sync failed: ${(error as Error).message.split('\n')[0]}`)
    }
  }

  const news = summary({
    landed,
    skipped,
    verdict,
    sha,
    runUrl,
    verified,
    dryRun: options.dryRun,
    deferred,
    runFailed,
    runStillRunning,
    completedTasks,
    coreLanded: core.landed,
    coreCompleted: core.completed,
    coreSkipped: core.skipped,
  })
  const report = [
    news,
    ...(batch?.news ? [batch.news] : []),
    ...(batch?.blamed ? [`#${batch.blamed.pr.number} did not land: ${batch.blamed.reason}`] : []),
    ...(reworked.length ? [`Sent back (conflict with main, red checks, broke the batch, or a commit that never landed): ${reworked.join(', ')}`] : []),
    ...(published.length ? [`Started npm publish: ${published.join(', ')}`] : []),
  ].join('\n\n')
  log('')
  log(report)

  if (options.listId && !options.dryRun) {
    const worthPosting = verdict.deploy || verdict.code !== 0 || completedTasks.length > 0 ||
      core.landed.length > 0 || core.completed.length > 0 || reworked.length > 0 || published.length > 0 || Boolean(batch?.news)
    if (worthPosting) {
      try {
        execFileSync('npx', ['tsx', 'scripts/post-list-message.ts', options.listId, report], {
          cwd: options.repo,
          encoding: 'utf8',
          timeout: 60_000,
          // This pass's login, handed over in the environment and never written down.
          env: { ...process.env, [SCRIPT_TOKEN_ENV]: (await astridAuth()).token },
        })
      } catch (error) {
        log(`  ⚠️  could not post to list chat: ${(error as Error).message.split('\n')[0]}`)
      }
    }
  }

  // ADEV-265: GitHub fires the schedule about every 6-9 hours and core CI cannot start this
  // workflow, so the run chains itself. `more`: it landed something and more green PRs remain
  // (only after progress, so a PR that keeps failing to land cannot loop). `wait`: a handoff's CI
  // is still running; the workflow waits a little and looks again, up to a chain-depth cap.
  const progressed = landed.length > 0 || core.landed.length > 0
  const more = progressed && (deferred.length > 0 || core.deferred > 0)
  const wait = waiting.length > 0 || core.waiting > 0 || batch?.waiting === true
  if (!options.dryRun && process.env.GITHUB_OUTPUT && (more || wait)) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${more ? 'more=true\n' : ''}${wait ? 'wait=true\n' : ''}`)
    if (more) log('  more eligible PRs remain — the workflow will chain another run')
    if (wait) log(`  ${waiting.length + core.waiting} handoff(s) still in CI${batch?.waiting ? ', and a batch being tested together' : ''} — the workflow will look again shortly`)
  }

  // A batch check that cannot run stops all landing, so the job goes red rather than quiet.
  if (batchFailed) process.exit(1)

  // A run still going is not a failure: exit clean and let the next tick verify (ADEV-268).
  if (verdict.deploy) process.exit(verified || runStillRunning ? 0 : 5)
  process.exit(verdict.code)
}

main().catch(error => {
  console.error(`land-and-deploy failed: ${error instanceof Error ? error.message : error}`)
  process.exit(1)
})

/**
 * ADEV-520: a task waits on its owner, in Ready, while a merge card is open. Once an owner answers
 * the newest card "1 — Land it", hand it back, in Doing, to the agent that wrote the card, so the
 * ordinary eligibility checks that follow see the agent's task again. Updates `task` in place.
 */
async function returnApprovedTask(
  task: { id: string; identifier?: string | null; statusRole?: string | null; assignee?: { id?: string; email?: string | null } | null },
  comments: Parameters<typeof mergeCardReturn>[0]['comments'],
  auth: Record<string, string>,
  dryRun: boolean,
  prNumber: number,
  headSha: string,
  files: Array<{ path: string }> | undefined,
  landerCovers = false,
): Promise<void> {
  const agentId = mergeCardReturn({ prNumber, headSha, task, comments, files, canMergeWorkflows: landerCovers })
  if (!agentId) {
    // ADEV-546: without the lander token, an approved workflow-file PR stays with the owner, who merges it on GitHub.
    if (changesWorkflowFiles(files).length && mergeCardReturn({ prNumber, headSha, task, comments })) {
      log(`  ${task.identifier ?? task.id}: merge card approved, but #${prNumber} changes workflow files — it stays with the owner to merge on GitHub`)
    }
    return
  }
  if (dryRun) {
    log(`  would hand ${task.identifier ?? task.id} back to ${agentId}: the owner approved its merge card`)
    // Simulate it, so the dry run reports what the real tick would land.
    task.statusRole = 'doing'
    task.assignee = { id: agentId }
    return
  }
  const put = await fetch(`${API}/api/v1/tasks/${task.id}`, {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ assigneeId: agentId, aiAgentId: agentId, statusRole: 'doing' }),
  })
  log(`  ${task.identifier ?? task.id}: the owner approved its merge card; back with ${agentId} in Doing (HTTP ${put.status})`)
  if (!put.ok) return
  const read = await fetch(`${API}/api/v1/tasks/${task.id}`, { headers: auth })
  const fresh = read.ok ? ((await read.json()) as { task?: typeof task }).task : undefined
  task.statusRole = 'doing'
  task.assignee = fresh?.assignee ?? { id: agentId }
}
