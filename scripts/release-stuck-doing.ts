#!/usr/bin/env tsx
/**
 * Move this agent's abandoned Doing claims back out of Doing.
 *
 * The rules and why they exist: scripts/lib/doing-release.ts. This is the I/O.
 *
 * Usage (both scheduled loops call it; astrid-ios runs it from ../astrid-web):
 *   # After a run: release exactly what that run claimed and left in Doing.
 *   npx tsx scripts/release-stuck-doing.ts --agent claude --claims-file <file> [--saved-branch <name>] [--repo <path>]
 *     [--harness-outcome <success|failure|…> --transcript <file>]   # ADEV-236: a harness that never started
 *   # Tick start: release claims idle for N minutes that no runner holds.
 *   npx tsx scripts/release-stuck-doing.ts --agent claude --list <listId> --stale-minutes 180 [--repo <path>]
 *   # ...or name the board instead of carrying its id (AWTD-1267; astrid-windows keeps no ids):
 *   npx tsx scripts/release-stuck-doing.ts --agent claude --board windows --stale-minutes 180 [--repo <path>]
 *   # Either, printing what would move and writing nothing:
 *   ... --dry-run
 *
 * `--repo` is where the task branches live (git ls-remote origin), so a release
 * can name the branch that carries the work. Defaults to the current directory, and
 * may be repeated. The board's other checkouts are searched too, found beside the
 * first --repo (AWTD-1510: the Windows board's [core] branches are in astrid-core;
 * scripts/lib/board-by-name.ts BOARD_CHECKOUTS). The board comes from --board, else
 * from the first --repo's origin. A found branch is named with its repo.
 * Branches already merged into origin/main there are never named (AWTD-1471).
 * `--saved-branch` names the branch the loop saved the run's unfinished work on
 * (a `wip/…` snapshot carries no task id); it is named first, for the run's claims.
 *
 * Exit 0 on success, including "nothing to release"; 1 on a usage or auth error.
 * Never fatal to the loop that calls it — a release that fails leaves a task in
 * Doing, which is the state it was already in.
 */

import { existsSync, readFileSync } from 'fs'
import { loadScriptEnv } from './lib/load-env'
import { resolveAgentAuthorId } from './lib/agent-author'
import { SweepApi } from './lib/sweep-api'
import { ownAgentAt, readOwnAgents } from './lib/own-agents'
import { harnessStartFailure } from './lib/harness-start'
import { boardTasksUrl } from './lib/board-read-url'
import { readCheckout, releaseCheckouts } from './lib/release-checkouts'
import { parseBoardTarget, resolveBoardListId, type BoardTarget } from './lib/board-by-name'
import {
  DEFAULT_STALE_DOING_MINUTES,
  isAbandonedClaim,
  isAwaitingBuild,
  isAwaitingDeploy,
  isAwaitingMerge,
  isFinishedOccurrence,
  keepsLiveClaim,
  isOrphanedDoing,
  parkFinishedOccurrence,
  isReleasableClaim,
  releaseDoingClaim,
  type CheckoutBranches,
  type DoingTask,
} from './lib/doing-release'
import { agentEmail } from '@/lib/brand/agent-emails'
import { FIXALL_CLAIM_MAILBOXES } from '@/lib/fixall-claim'
import { DOING_STATUS_ROLE } from '@/lib/task-status'
import { handbackWrite } from './lib/handback'
import { deriveWorkerIdentity } from '../packages/astrid-sdk/src/worker-identity'

loadScriptEnv()

const API = 'https://astrid.cc'

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i === -1 ? undefined : process.argv[i + 1]
}

/** Every value of a repeatable flag, e.g. `--repo a --repo b`. */
function args(name: string): string[] {
  const values: string[] = []
  process.argv.forEach((value, i) => {
    if (value === name && process.argv[i + 1]) values.push(process.argv[i + 1])
  })
  return values
}

async function main() {
  const mailbox = arg('--agent')
  const claimsFile = arg('--claims-file')
  const staleMinutes = Number(arg('--stale-minutes') ?? DEFAULT_STALE_DOING_MINUTES)
  const repos = args('--repo')
  if (repos.length === 0) repos.push(process.cwd())
  const dryRun = process.argv.includes('--dry-run')
  // Where the loop saved this run's unfinished work (AWTD-1471). Only the run's own
  // claims get it; the idle backstop has no way to know which run a branch came from.
  const savedBranch = arg('--saved-branch')
  // ADEV-236: the harness step's outcome and its transcript. A failure with nothing printed means
  // the harness never started, and that release does not count toward "released twice".
  const harnessOutcome = arg('--harness-outcome')
  const transcriptPath = arg('--transcript')
  const couldNotStart = harnessOutcome
    ? harnessStartFailure({
        outcome: harnessOutcome,
        transcript: transcriptPath && existsSync(transcriptPath) ? readFileSync(transcriptPath, 'utf8') : '',
      })
    : null

  const usage =
    'Usage: release-stuck-doing.ts --agent <mailbox> (--claims-file <file> [--saved-branch <name>] | (--list <listId> | --board <web|ios|windows|android>) [--stale-minutes N]) [--repo <path>]... [--dry-run]'
  let target: BoardTarget | null
  try {
    target = parseBoardTarget({ list: arg('--list'), board: arg('--board') })
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : error}\n${usage}`)
    process.exit(1)
  }
  if (!mailbox || !FIXALL_CLAIM_MAILBOXES.includes(mailbox) || (!claimsFile && !target)) {
    console.error(usage)
    process.exit(1)
  }
  if (!Number.isFinite(staleMinutes) || staleMinutes <= 0) {
    console.error(`--stale-minutes must be a positive number, not "${arg('--stale-minutes')}"`)
    process.exit(1)
  }

  // A run that claimed nothing leaves an empty or absent file: nothing to do,
  // and no reason to spend a token request finding that out.
  const claimed = claimsFile && existsSync(claimsFile)
    ? Array.from(new Set(readFileSync(claimsFile, 'utf8').split('\n').map(s => s.trim()).filter(Boolean)))
    : []
  if (claimsFile && !target && claimed.length === 0) return

  const clientId = process.env.ASTRID_OAUTH_CLIENT_ID
  const clientSecret = process.env.ASTRID_OAUTH_CLIENT_SECRET
  if (!clientId || !clientSecret) {
    console.error('RELEASE: skipped — ASTRID_OAUTH_CLIENT_ID / ASTRID_OAUTH_CLIENT_SECRET missing')
    process.exit(1)
  }
  const tokenResponse = await fetch(`${API}/api/v1/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }),
  })
  if (!tokenResponse.ok) {
    console.error(`RELEASE: skipped — OAuth token request failed with HTTP ${tokenResponse.status}`)
    process.exit(1)
  }
  const { access_token: token } = await tokenResponse.json()
  const auth = { 'X-OAuth-Token': token }

  // A board named but not found is an error, never an empty board: an empty
  // board reads exactly like "no stuck claims", the silent failure that naming
  // the board instead of carrying its id exists to avoid.
  let listId: string | undefined
  if (target?.kind === 'list') listId = target.listId
  if (target?.kind === 'board') {
    try {
      listId = await resolveBoardListId({ board: target.board, auth, origin: API })
    } catch (error) {
      console.error(`RELEASE: ${error instanceof Error ? error.message : error}`)
      process.exit(1)
    }
  }

  const report = (...args: unknown[]) => console.log(...args)
  const authorId = await resolveAgentAuthorId({ mailbox, accessToken: token, warn: report })
  const sweep = new SweepApi(auth, dryRun, report, authorId)
  const ownAgents = await readOwnAgents({ accessToken: token, warn: report })
  // Signed as whoever held the task: a reply to a handback resumes the agent that wrote it (ADEV-1403).
  const apiSignedBy = (authorId: string | null, sweep: SweepApi) => ({
    setStatus: (task: { id: string }, role: string) => sweep.setStatus(task, role),
    comment: (task: { id: string }, content: string) => sweep.comment(task, content),
    // R4: the Inbox, assigned to the person, in one write (scripts/lib/handback.ts).
    handBack: async (task: { id: string }, personId: string | null) => {
      if (dryRun) return
      const response = await fetch(`${API}/api/v1/tasks/${task.id}`, {
        method: 'PUT',
        headers: { ...auth, 'Content-Type': 'application/json' },
        // Signed like the sweep's own writes (AWTD-1620): the handback is the agent's act.
        body: JSON.stringify({
          ...(personId ? handbackWrite(personId) : { statusRole: null }),
          ...(authorId ? { aiAgentId: authorId } : {}),
        }),
      })
      if (!response.ok) report(`  ⚠️ could not hand back ${task.id}: HTTP ${response.status}`)
    },
  })

  const getTask = async (id: string): Promise<DoingTask | null> => {
    const response = await fetch(`${API}/api/v1/tasks/${encodeURIComponent(id)}`, { headers: auth })
    if (!response.ok) return null
    const body = await response.json()
    return (body.task ?? body) as DoingTask
  }

  const email = agentEmail(mailbox)
  const now = new Date()
  // Every checkout the board's workflow can touch (AWTD-1510), read once and only if needed.
  let checkouts: CheckoutBranches[] | null = null
  const checkoutsOnce = () =>
    (checkouts ??= releaseCheckouts({ repos, board: target?.kind === 'board' ? target.board : null }).map(readCheckout))

  // Candidates: what this run claimed, plus (tick start) everything in Doing on the board.
  const candidates: Array<{ id: string; mode: 'claims' | 'stale' }> = claimed.map(id => ({ id, mode: 'claims' }))
  if (listId) {
    // Without descriptions (AWTD-1237): this reads id, identifier, statusRole
    // and updatedAt to decide what is stuck, and never the text.
    const response = await fetch(
      boardTasksUrl({ boardId: listId, limit: 500, origin: API }),
      { headers: auth },
    )
    if (!response.ok) {
      console.error(`RELEASE: could not read the board — HTTP ${response.status}`)
      process.exit(1)
    }
    const body = await response.json()
    const tasks: DoingTask[] = body.tasks ?? []
    for (const task of tasks) {
      if ((task.statusRole ?? '').toLowerCase() === DOING_STATUS_ROLE) candidates.push({ id: task.id, mode: 'stale' })
    }
  }

  const ownSession = deriveWorkerIdentity().session
  let released = 0
  for (const { id, mode } of candidates) {
    const task = await getTask(id)
    // An unassigned Doing task on the board is nobody's claim, so the idle backstop
    // takes it too (AWTD-1409); a run's own claims are always assigned.
    const releasable = task && (isReleasableClaim(task, email, ownAgents) || (mode === 'stale' && isOrphanedDoing(task)))
    if (!task || !releasable) continue
    // ADEV-26: a live lease is a runner heartbeating this task now, whoever's mailbox it is,
    // unless it is this run's own claim and the run is over (ADEV-1094).
    if (keepsLiveClaim(task, now, { mode, ownSession })) {
      console.log(`  RELEASE: ${task.identifier ?? task.id} kept — its claim lease is live until ${task.claimLeaseExpiresAt}`)
      continue
    }
    const holder = ownAgentAt(task.assignee?.email, ownAgents)
    const api = holder ? apiSignedBy(holder.id, new SweepApi(auth, dryRun, report, holder.id)) : apiSignedBy(authorId, sweep)
    const comments = await sweep.comments(task)
    // Done and pushed: it waits for its build (iOS, close-built-tasks closes it) or its
    // production deploy (web, R6: land-and-deploy completes it) or its astrid-core merge
    // (AWTD-1682: land-and-deploy merges it and completes it) in Doing, on purpose.
    if (isAwaitingBuild(comments) || isAwaitingDeploy(comments) || isAwaitingMerge(comments)) continue
    if (mode === 'stale' && !isAbandonedClaim({ updatedAt: task.updatedAt, comments, now, staleMinutes })) continue
    // A recurring task whose occurrence is done and whose date has moved on: park it until
    // that date instead of calling it unfinished (AWTD-914, 2026-10-30). After the idle
    // check, so the stale sweep never moves a task a live session just rescheduled.
    if (isFinishedOccurrence(task, now)) {
      await parkFinishedOccurrence({ task, now, api })
      released += 1
      console.log(`  RELEASE: ${task.identifier ?? task.id} → Waiting (recurring occurrence finished; next due ${task.dueDateTime})${dryRun ? ' [dry run]' : ''}`)
      continue
    }

    const why = mode === 'claims'
      ? 'The scheduled run that claimed it ended before finishing it.'
      : `It sat in Doing with no activity for over ${Math.round(staleMinutes / 60 * 10) / 10}h, so the session that claimed it is gone.`
    const outcome = await releaseDoingClaim({
      task,
      comments,
      branches: [],
      checkouts: checkoutsOnce(),
      savedBranch: mode === 'claims' ? savedBranch : null,
      why,
      couldNotStart: mode === 'claims' ? couldNotStart : null,
      ownAgents,
      api,
    })
    released += 1
    const label = task.identifier ?? task.id
    console.log(
      outcome.action === 'handback'
        ? `  RELEASE: ${label} → Inbox, handed back (second release)${dryRun ? ' [dry run]' : ''}`
        : `  RELEASE: ${label} → Ready (${mode === 'claims' ? (couldNotStart ? 'its run could not start; not counted' : 'its run ended mid-task') : 'abandoned claim'})${dryRun ? ' [dry run]' : ''}`,
    )
  }
  if (released === 0 && listId) console.log('  RELEASE: no stuck Doing claims')
}

main().catch(error => {
  console.error(`RELEASE: failed — ${error instanceof Error ? error.message : error}`)
  process.exit(1)
})
