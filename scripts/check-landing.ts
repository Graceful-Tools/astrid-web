#!/usr/bin/env npx tsx
/**
 * The landing watch (ADEV-1501), run by landing-watch.yml about every ten minutes. It reads the
 * ship and deploy runs and the PRs ready to land, then files, updates or completes one
 * "Web deploys are stuck" task. The decisions live in scripts/lib/landing-watch.ts.
 *
 * It is not part of agent-ship.yml, because it must work when that job cannot start.
 * A failed read throws: an unreadable GitHub or board never completes the task.
 *
 * Inputs (environment): GH_TOKEN (Actions, checks and pull requests: read),
 * ASTRID_OAUTH_CLIENT_ID, ASTRID_OAUTH_CLIENT_SECRET
 *
 * Usage:
 *   npx tsx scripts/check-landing.ts --list <boardId> [--dry-run]
 *   npx tsx scripts/check-landing.ts --explain <runId>               # the step and error it would name
 *   npx tsx scripts/check-landing.ts --replay <fromISO> <untilISO>   # past runs only; writes nothing
 */
import { execFile, execFileSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { loadScriptEnv } from './lib/load-env'
import { SCRIPT_TOKEN_ENV, scriptApiOrigin, scriptClient } from './lib/script-client'
import { resolveAgentAuthorId } from './lib/agent-author'
import { readOwnAgents } from './lib/own-agents'
import { movedOnlyByMainMerge } from './lib/main-merge-range'
import { cloudHandoffEligible, mergeApprovedAt, type CloudHandoffComment, type CloudHandoffTask } from './lib/cloud-handoff'
import { isAwaitingDeploy, isAwaitingMerge, type ReleaseComment } from './lib/doing-release'
import { failedLogArgs } from './lib/ci-logs'
import { landablePullRequests, newestHandoffAt, taskIdsInBranch, type PrCheck, type PullRequestSummary } from './lib/land-and-deploy'
import {
  LANDING_TASK_TITLE,
  confirmedFailure,
  failureDetail,
  isBeingWorked,
  landableSince,
  landingChatMessage,
  lastLanding,
  openLandingTask,
  overduePrs,
  planLanding,
  replayRuns,
  type FailureDetail,
  type LandablePr,
  type OpenLandingTask,
  type RunJob,
  type WorkflowRun,
} from './lib/landing-watch'

loadScriptEnv()

const SHIP_WORKFLOW = 'agent-ship.yml'
const DEPLOY_WORKFLOW = 'production-deployment.yml'
const OPEN_TASK_LIMIT = 500
const REPLAY_STEP_MINUTES = 10
/** Enough history before a replay window to know the two runs that came before it. */
const REPLAY_LOOKBACK_MS = 6 * 3_600_000
/** How long to wait before a failure is read a second time. */
const CONFIRM_AFTER_MS = 30_000
/** PRs read at once. */
const PR_BATCH = 6

const git = (args: string[]) => execFileSync('git', args, { encoding: 'utf8', timeout: 60_000 })
const run = promisify(execFile)
const gh = async (args: string[]) =>
  (await run('gh', args, { encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024 })).stdout
const firstLine = (error: unknown) => (error as Error).message.split('\n')[0]

/**
 * A workflow's runs on main. Asked once per conclusion, because skipped and cancelled ship runs
 * outnumber the decided ones and would fill a single page. startup_failure is not a filter GitHub
 * offers, so a live check also reads the newest unfiltered page. A replay leaves it out.
 */
async function readRuns(workflow: string, window?: string): Promise<WorkflowRun[]> {
  const pages = await Promise.all(['success', 'failure', 'timed_out', ...(window ? [] : ['completed'])].map(status =>
    gh(['api', `repos/{owner}/{repo}/actions/workflows/${workflow}/runs?branch=main&status=${status}&per_page=${window ? 100 : 30}${window ?? ''}`,
      ...(window ? ['--paginate'] : []),
      '--jq', '.workflow_runs[] | {id, conclusion, completedAt: .updated_at, url: .html_url}'])))
  const runs = pages.flatMap(page => page.split('\n').filter(Boolean).map(line => JSON.parse(line) as WorkflowRun))
  return [...new Map(runs.map(one => [one.id, one])).values()]
}

/** The failing step and error of a run. The alert matters more than its detail, so an unreadable log is not an error. */
async function readDetail(id: number): Promise<FailureDetail> {
  const unread = (what: string) => (error: unknown) => {
    console.log(`run ${id}: its ${what} could not be read (${firstLine(error)})`)
    return ''
  }
  const [jobs, log] = await Promise.all([
    gh(['run', 'view', String(id), '--json', 'jobs']).catch(unread('jobs')),
    gh(failedLogArgs(String(id))).catch(unread('log')),
  ])
  return failureDetail(jobs ? (JSON.parse(jobs) as { jobs: RunJob[] }).jobs : [], log)
}

/** The newest run and why it failed, when the workflow's last two decided runs failed. */
async function readFailure(workflow: string): Promise<(WorkflowRun & FailureDetail) | null> {
  const newest = await confirmedFailure(() => readRuns(workflow), () => sleep(CONFIRM_AFTER_MS), () => new Date())
  return newest && { ...newest, ...(await readDetail(newest.id)) }
}

type TimedCheck = PrCheck & { completedAt?: string | null }

/** A PR's checks. gh exits non-zero on a red or pending check with the JSON on stdout; any other failure throws. */
async function readChecks(number: number): Promise<TimedCheck[]> {
  try {
    return JSON.parse(await gh(['pr', 'checks', String(number), '--json', 'name,bucket,workflow,completedAt'])) as TimedCheck[]
  } catch (error) {
    const { stdout, stderr } = error as { stdout?: string; stderr?: string }
    if (stdout?.trim()) return JSON.parse(stdout) as TimedCheck[]
    if (/no checks reported/i.test(stderr ?? '')) return []
    throw error
  }
}

/**
 * The PRs the ship bot could land now, by its own rules (landablePullRequests). A PR held for a
 * person or a review is not one, and neither is any `.github/` change, whose tier is not read here.
 */
async function readLandable(listId: string, client: ReturnType<typeof scriptClient>, token: string): Promise<LandablePr[]> {
  const [listing, ownAgents] = await Promise.all([
    gh(['pr', 'list', '--state', 'open', '--limit', '200', '--json',
      'number,url,headRefName,headRefOid,baseRefName,isDraft,mergeable,mergeStateStatus,files']),
    readOwnAgents({ accessToken: token, warn: message => console.log(message), apiBase: scriptApiOrigin() }),
  ])
  const candidates = (JSON.parse(listing) as PullRequestSummary[])
    .filter(pr => pr.headRefName.startsWith('agent/') && pr.baseRefName === 'main' && !pr.isDraft && pr.mergeable === 'MERGEABLE')

  const read = async (pr: PullRequestSummary): Promise<Array<{ pr: PullRequestSummary; since: Date }>> => {
    const identifier = taskIdsInBranch(pr.headRefName)[0]
    if (!identifier || !pr.headRefOid) return []
    let task: CloudHandoffTask & { id: string }
    let comments: CloudHandoffComment[]
    try {
      task = await client.getTask(identifier) as CloudHandoffTask & { id: string }
      comments = await client.getComments(task.id) as CloudHandoffComment[]
    } catch (error) {
      // As in the ship bot (ADEV-1484): one deleted task or mistyped key must not hide the rest.
      console.log(`#${pr.number}: ${identifier} could not be read (${firstLine(error)})`)
      return []
    }
    if (!isAwaitingDeploy(comments) || !cloudHandoffEligible({
      branch: pr.headRefName, headSha: pr.headRefOid, listId, task, comments, ownAgents,
      movedOnlyByMainMerge: (marked, head) => movedOnlyByMainMerge(git, marked, head),
    })) return []
    const checks = await readChecks(pr.number)
    const approvedAt = mergeApprovedAt({ prNumber: pr.number, headSha: pr.headRefOid, task, comments })
    return [{
      pr: {
        ...pr, checks, cloudHandoffValid: true,
        personApproved: approvedAt !== null,
        handoffTask: { id: task.id, identifier: task.identifier },
      },
      since: landableSince(newestHandoffAt(comments), checks.map(check => check.completedAt), approvedAt),
    }]
  }

  const handedOff: Array<{ pr: PullRequestSummary; since: Date }> = []
  for (let i = 0; i < candidates.length; i += PR_BATCH) {
    handedOff.push(...(await Promise.all(candidates.slice(i, i + PR_BATCH).map(read))).flat())
  }
  const land = new Set(landablePullRequests(handedOff.map(one => one.pr)).land.map(pr => pr.number))
  return handedOff
    .filter(({ pr }) => land.has(pr.number))
    .map(({ pr, since }) => ({ number: pr.number, url: pr.url ?? '', identifier: pr.handoffTask?.identifier ?? null, landableSince: since }))
    .sort((a, b) => a.landableSince.getTime() - b.landableSince.getTime())
}

/** When an agent PR last landed on main. The page is by creation, so it is long enough to hold a PR that waited. */
async function readLastLanding(): Promise<Date | null> {
  return lastLanding(JSON.parse(await gh(['pr', 'list', '--state', 'merged', '--base', 'main', '--limit', '100', '--json', 'headRefName,mergedAt'])))
}

async function replay(fromArg: string | undefined, untilArg: string | undefined) {
  const from = new Date(fromArg ?? '')
  const until = new Date(untilArg ?? '')
  if (Number.isNaN(from.getTime()) || Number.isNaN(until.getTime())) throw new Error('--replay needs <fromISO> <untilISO>')
  const seconds = (when: Date) => `${when.toISOString().slice(0, 19)}Z`
  const window = `&created=${seconds(new Date(from.getTime() - REPLAY_LOOKBACK_MS))}..${seconds(until)}`
  const [ship, deploy] = await Promise.all([readRuns(SHIP_WORKFLOW, window), readRuns(DEPLOY_WORKFLOW, window)])
  for (const [name, runs] of [['ship', ship], ['deploy', deploy]] as const) {
    const inWindow = runs.filter(one => one.completedAt >= seconds(from) && one.completedAt <= seconds(until))
    for (const one of inWindow.sort((a, b) => a.completedAt.localeCompare(b.completedAt))) {
      console.log(`${one.completedAt}  ${name}  ${one.conclusion}  ${one.url}`)
    }
  }
  console.log(`\nA check every ${REPLAY_STEP_MINUTES} minutes from ${from.toISOString()}:`)
  for (const event of replayRuns({ ship, deploy, from, until, stepMinutes: REPLAY_STEP_MINUTES })) {
    const why = [event.ship && `ship run ${event.ship.id}`, event.deploy && `deploy ${event.deploy.id}`].filter(Boolean).join(', ')
    console.log(`${event.at.toISOString()}  ${event.action}${why ? `  (${why})` : ''}`)
  }
}

async function main() {
  const args = process.argv.slice(2)
  const replayAt = args.indexOf('--replay')
  if (replayAt >= 0) return replay(args[replayAt + 1], args[replayAt + 2])
  const explainAt = args.indexOf('--explain')
  if (explainAt >= 0) {
    const id = Number(args[explainAt + 1])
    if (!Number.isInteger(id)) throw new Error('--explain needs a run id')
    const { step, error } = await readDetail(id)
    return console.log(`step:  ${step}\nerror: ${error}`)
  }

  const listFlag = args.indexOf('--list')
  const listId = listFlag >= 0 ? args[listFlag + 1] : undefined
  const dryRun = args.includes('--dry-run')
  if (!listId) throw new Error('Usage: check-landing.ts --list <boardId> [--dry-run]')
  const clientId = process.env.ASTRID_OAUTH_CLIENT_ID
  const clientSecret = process.env.ASTRID_OAUTH_CLIENT_SECRET
  if (!clientId || !clientSecret) throw new Error('ASTRID_OAUTH_CLIENT_ID / ASTRID_OAUTH_CLIENT_SECRET are not set')
  const client = scriptClient({ clientId, clientSecret })
  const token = await client.accessToken()

  const readOpen = async (): Promise<OpenLandingTask | null> => {
    const { tasks, meta } = await client.getBoardTasks({ listId, limit: OPEN_TASK_LIMIT })
    const listed = openLandingTask(tasks)
    // A partial read that shows no open task could hide one, and filing then would repeat the alert.
    if (!listed && (meta?.total ?? 0) > OPEN_TASK_LIMIT) throw new Error(`the board has ${meta?.total} open tasks, more than the ${OPEN_TASK_LIMIT} read`)
    if (!listed) return null
    const [task, comments] = await Promise.all([client.getTask(listed.id), client.getComments(listed.id)])
    // In any lane: a merge card moves a handed-off task to its owner in Ready.
    const handedOff = isAwaitingDeploy(comments as ReleaseComment[]) || isAwaitingMerge(comments as ReleaseComment[])
    return { id: task.id, description: task.description, handedOff, beingWorked: isBeingWorked(task, new Date()) }
  }

  const now = new Date()
  const [open, waiting, lastLandedAt, ship, deploy] = await Promise.all([
    readOpen(),
    readLandable(listId, client, token),
    readLastLanding(),
    readFailure(SHIP_WORKFLOW),
    readFailure(DEPLOY_WORKFLOW),
  ])
  const problems = { ship, deploy, waiting, overdue: overduePrs(waiting, now, lastLandedAt) }
  const plan = planLanding(problems, open)
  console.log(`ship: ${ship ? 'FAILING' : 'ok'}, deploys: ${deploy ? 'FAILING' : 'ok'}, ` +
    `PRs ready to land: ${waiting.length} (${problems.overdue.length} overdue), ` +
    `last landing: ${lastLandedAt?.toISOString() ?? 'none found'}; ${plan.action}`)
  if (dryRun) {
    if ('description' in plan) console.log(`\n${plan.description}`)
    return
  }
  if (plan.action === 'none') return

  const aiAgentId = await resolveAgentAuthorId({ mailbox: 'claude', accessToken: token, apiBase: scriptApiOrigin(), warn: message => console.log(message) })
  // Without it the task would be unassigned and read as the board owner's own note.
  if (!aiAgentId) throw new Error('the claude agent could not be resolved')
  const write = async (path: string, method: string, body: Record<string, unknown>) => {
    const response = await fetch(`${scriptApiOrigin()}/api/v1/tasks${path}`, {
      method,
      headers: { 'X-OAuth-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, aiAgentId }),
    })
    if (!response.ok) throw new Error(`${plan.action} failed: HTTP ${response.status}`)
    return (await response.json()) as { task?: { id?: string } }
  }

  if (plan.action === 'complete' && open) {
    await client.addComment(open.id, 'Landing works again: the last two ship runs and the last two deploys did not both fail, and no finished PR is overdue.', { aiAgentId })
    await write(`/${encodeURIComponent(open.id)}`, 'PUT', { completed: true })
  } else if (plan.action === 'update' && open) {
    await write(`/${encodeURIComponent(open.id)}`, 'PUT', { description: plan.description })
  } else if (plan.action === 'file') {
    const { task } = await write('', 'POST', {
      title: LANDING_TASK_TITLE, description: plan.description, priority: 3,
      listIds: [listId], assigneeId: aiAgentId, statusRole: 'ready',
    })
    if (!task?.id) throw new Error('the task was filed but its id was not returned, so the chat was not told')
    execFileSync('npx', ['tsx', 'scripts/post-list-message.ts', listId, landingChatMessage(task.id, problems)], {
      stdio: 'inherit', timeout: 60_000, env: { ...process.env, [SCRIPT_TOKEN_ENV]: token },
    })
  }
}

main().catch(error => {
  console.error(`check-landing failed: ${error instanceof Error ? error.message : error}`)
  process.exit(1)
})
