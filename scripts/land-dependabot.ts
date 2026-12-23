#!/usr/bin/env npx tsx
/**
 * ADEV-482: land Dependabot PRs in the sibling repos from the web ship bot, so Jon never merges
 * one on GitHub. The decisions are in scripts/lib/dependabot-landing.ts; this file gathers facts,
 * applies them, and reports.
 *
 * Per repo, per tick:
 * - a green, clean minor/patch update with no workflow change is squash-merged at the inspected
 *   head (at most --max-land per repo);
 * - a red or conflicting one gets a Ready board task for an agent to fix or close;
 * - a major, 0.x-minor or workflow update that is green gets a board task carrying the Astrid merge
 *   card, which the claude agent posts and then hands to the board owner in Ready (ADEV-520). The
 *   owner's "1 — Land it" at the current head lands it on a later tick (personApprovedMerge, the
 *   same check web PRs use);
 * - an open `[dependabot]` task whose PR merged moves to Testing for a person; one whose PR
 *   closed unmerged is completed (ADEV-813).
 *
 * Writes to the sibling repos use ASTRID_SIBLING_GH_TOKEN (an Agent CI app token minted by
 * agent-ship.yml). astrid-web (ADEV-813) uses the job's GH_TOKEN, and ASTRID_LANDER_GH_TOKEN to
 * merge a workflow change; its green minor/patch updates are left to dependabot-auto-merge.yml.
 * A repo with no token for it is only read and reported.
 *
 * Usage:
 *   npx tsx scripts/land-dependabot.ts --list-id <boardId> --repo Graceful-Tools/astrid-windows \
 *     [--repo Graceful-Tools/astrid-ios ...] [--dry-run] [--max-land 1]
 */

import { execFileSync } from 'child_process'
import { existsSync, readFileSync } from 'fs'
import { loadScriptEnv } from './lib/load-env'
import { resolveAgentAuthorId } from './lib/agent-author'
import { boardTasksUrl } from './lib/board-read-url'
import { SweepApi } from './lib/sweep-api'
import { mergeApprovalRequestComment, mergeCardHandover, personApprovedMerge, MERGE_APPROVAL_REQUEST } from './lib/cloud-handoff'
import {
  dependabotTaskDescription,
  dependabotTaskRef,
  dependabotGhToken,
  mergeTokenDiffersFromRead,
  approvedWaitHandover,
  dependabotTaskOnClose,
  dependabotTaskTitle,
  dependabotVerdict,
  dependabotVerdictFor,
  findDependabotTask,
  shipPassNeeded,
  nextChainDepth,
  type DependabotPullRequest,
} from './lib/dependabot-landing'

loadScriptEnv()

const API = 'https://astrid.cc'

function parseArgs(argv: string[]) {
  const value = (flag: string) => {
    const index = argv.indexOf(flag)
    return index === -1 ? null : argv[index + 1] ?? null
  }
  return {
    listId: value('--list-id'),
    repos: argv.flatMap((arg, i) => (arg === '--repo' && argv[i + 1] ? [argv[i + 1]] : [])),
    dryRun: argv.includes('--dry-run'),
    maxLand: Number(value('--max-land') ?? 1),
  }
}

const options = parseArgs(process.argv.slice(2))
const log = (...args: unknown[]) => console.log(...args)

/** `token` comes from `dependabotGhToken`: the right one differs by repo and PR (ADEV-813). */
function gh(args: string[], token: string | null): string {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, ...(token ? { GH_TOKEN: token } : {}) },
  }).toString()
}

function checksOf(repo: string, number: number, token: string | null): Array<{ name: string; bucket: string }> {
  let raw = '[]'
  try {
    raw = gh(['pr', 'checks', String(number), '--repo', repo, '--json', 'name,bucket'], token)
  } catch (error) {
    // gh exits 8 while checks are pending and 1 when one failed; the JSON is still on stdout.
    const stdout = (error as { stdout?: Buffer | string }).stdout
    if (stdout) raw = stdout.toString()
  }
  try {
    return JSON.parse(raw)
  } catch {
    return []
  }
}

interface BoardTask {
  id: string
  title: string
  completed?: boolean
  statusRole?: string | null
}

async function main() {
  if (!options.listId || options.repos.length === 0) {
    console.error('Usage: land-dependabot.ts --list-id <boardId> --repo <owner/name> [--repo …] [--dry-run]')
    process.exit(1)
  }
  // Per repo (ADEV-813): set at the top of each repo's pass from the token that repo uses.
  let canWrite = false

  const tokenResponse = await fetch(`${API}/api/v1/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'client_credentials',
      client_id: process.env.ASTRID_OAUTH_CLIENT_ID, client_secret: process.env.ASTRID_OAUTH_CLIENT_SECRET }),
  })
  if (!tokenResponse.ok) throw new Error(`Astrid authentication failed: HTTP ${tokenResponse.status}`)
  const token = ((await tokenResponse.json()) as { access_token: string }).access_token
  const auth = { 'X-OAuth-Token': token }
  const agentId = await resolveAgentAuthorId({ mailbox: 'claude', accessToken: token, warn: log })
  const api = new SweepApi(auth, options.dryRun, (...args) => log(args.join(' ')), agentId)

  const boardResponse = await fetch(boardTasksUrl({ boardId: options.listId, limit: 500 }), { headers: auth })
  if (!boardResponse.ok) throw new Error(`Board read failed: HTTP ${boardResponse.status}`)
  const boardBody = await boardResponse.json()
  const board: BoardTask[] = (boardBody.tasks ?? boardBody).filter((task: BoardTask) => !task.completed)

  const landed: string[] = []
  const filed: string[] = []
  const completed: string[] = []
  const testing: string[] = []

  // ADEV-783/813: a merged PR is work on main, so its task waits in Testing for a person.
  const toTesting = async (task: BoardTask) => {
    const result = await api.moveToTesting(task)
    if (result === 'completed') completed.push(task.title)
    else if (result === 'testing') testing.push(task.title)
    task.statusRole = 'testing'
  }

  const createTask = async (title: string, description: string, statusRole: string, assigneeId: string | null) => {
    if (!canWrite) {
      log(`  would file "${title}" (${statusRole})`)
      return null
    }
    const response = await fetch(`${API}/api/v1/tasks`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, description, listIds: [options.listId], statusRole, isPrivate: false,
        ...(assigneeId ? { assigneeId } : {}), aiAgentId: agentId }),
    })
    if (!response.ok) {
      log(`  ⚠️  could not file "${title}": HTTP ${response.status}`)
      return null
    }
    const body = await response.json()
    const task = (body.task ?? body) as BoardTask
    board.push({ ...task, title })
    filed.push(title)
    return task
  }

  const merge = (repo: string, pr: DependabotPullRequest): boolean => {
    const ref = `${repo}#${pr.number}`
    const mergeToken = dependabotGhToken(repo, process.env, pr)
    if (!canWrite || !mergeToken) {
      log(canWrite ? `  ${ref} has no token that may merge it (a workflow change needs the lander token)`
        : `  would land ${ref} (${pr.title})`)
      return false
    }
    try {
      gh(['pr', 'merge', String(pr.number), '--repo', repo, '--squash', '--match-head-commit', pr.headRefOid!], mergeToken)
    } catch (error) {
      let state = ''
      try {
        state = (JSON.parse(gh(['pr', 'view', String(pr.number), '--repo', repo, '--json', 'state'], mergeToken)) as { state?: string }).state ?? ''
      } catch { /* unreadable: treat as not merged */ }
      if (state !== 'MERGED') {
        log(`  ⚠️  ${ref} could not land: ${(error as Error).message.split('\n')[0]}`)
        return false
      }
    }
    log(`  landed ${ref} (${pr.title})`)
    landed.push(ref)
    return true
  }

  for (const repo of options.repos) {
    const repoName = repo.split('/').pop()!
    const readToken = dependabotGhToken(repo, process.env)
    canWrite = Boolean(readToken) && !options.dryRun
    if (!readToken) log(`  (${repo}: no token for it in this run: reading and reporting only)`)
    let prs: DependabotPullRequest[] = []
    try {
      prs = JSON.parse(gh(['pr', 'list', '--repo', repo, '--state', 'open', '--author', 'app/dependabot', '--limit', '50',
        '--json', 'number,title,body,headRefName,headRefOid,baseRefName,isDraft,isCrossRepository,mergeStateStatus,author,files,url'], readToken))
    } catch (error) {
      log(`  ⚠️  ${repo}: could not list PRs: ${(error as Error).message.split('\n')[0]}`)
      continue
    }
    const open = new Set(prs.map(pr => pr.number))
    let landedHere = 0

    for (const listed of prs) {
      const pr: DependabotPullRequest & { url?: string } = { ...listed, checks: checksOf(repo, listed.number, readToken) }
      const ref = `${repo}#${pr.number}`
      const url = pr.url ?? `https://github.com/${repo}/pull/${pr.number}`
      // ADEV-813: what the repo's own auto-merge workflow lands is left to it.
      if (dependabotVerdictFor(repo, pr).action === 'ignore') continue
      const verdict = dependabotVerdict(pr)
      const existing = findDependabotTask(board, repo, pr.number)

      if (verdict.action === 'ignore') continue
      if (verdict.action === 'wait') {
        log(`  ${ref} waits — ${verdict.why}`)
        continue
      }
      if (verdict.action === 'land') {
        if (landedHere >= options.maxLand) {
          log(`  ${ref} is green too — left for the next tick`)
          continue
        }
        if (merge(repo, pr)) {
          landedHere++
          if (existing && canWrite) {
            await api.comment(existing, `✅ The ship bot landed ${ref} (${pr.headRefOid}).`)
            await toTesting(existing)
          }
        }
        continue
      }
      if (verdict.action === 'fix') {
        if (!existing) {
          await createTask(dependabotTaskTitle(repo, pr), dependabotTaskDescription({ repo, pr, url, verdict }), 'ready', null)
        }
        log(`  ${ref} needs a fix — ${verdict.why}`)
        continue
      }

      // A person decides. File the task with the card, or read the answer on the one there is.
      let task = existing
      if (!task) {
        task = await createTask(dependabotTaskTitle(repo, pr), dependabotTaskDescription({ repo, pr, url, verdict }), 'doing', agentId)
      }
      if (!task) continue
      const taskResponse = await fetch(`${API}/api/v1/tasks/${task.id}`, { headers: auth })
      const commentsResponse = await fetch(`${API}/api/v1/tasks/${task.id}/comments`, { headers: auth })
      if (!taskResponse.ok || !commentsResponse.ok) {
        log(`  ⚠️  ${ref}: could not read its task (HTTP ${taskResponse.status}/${commentsResponse.status})`)
        continue
      }
      const full = (await taskResponse.json()).task
      const comments = (await commentsResponse.json()).comments ?? []
      if (personApprovedMerge({ prNumber: pr.number, headSha: pr.headRefOid!, task: full, comments })) {
        // ADEV-1129: judge it with the token that will merge it; the listing token reads BLOCKED
        // for a .github/ change it could not merge. Anything not CLEAN there still waits.
        let mergeState = pr.mergeStateStatus
        if (mergeTokenDiffersFromRead(repo, process.env, pr)) {
          try {
            mergeState = (JSON.parse(gh(['pr', 'view', String(pr.number), '--repo', repo, '--json', 'mergeStateStatus'],
              dependabotGhToken(repo, process.env, pr))) as { mergeStateStatus?: string }).mergeStateStatus
          } catch { /* unreadable: keep the listing's answer */ }
        }
        if (mergeState !== 'CLEAN') {
          log(`  ${ref} is approved but its merge state is ${mergeState}`)
          // Keep it where no cloud worker claims it while it waits for the ship bot.
          const wait = approvedWaitHandover(full ?? {})
          if (canWrite && wait && full?.assignee?.id !== wait.assigneeId) {
            await fetch(`${API}/api/v1/tasks/${task.id}`, {
              method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(wait),
            })
          }
        } else if (merge(repo, pr)) {
          landedHere++
          await api.comment(task, `✅ Approved in Astrid; the ship bot landed ${ref} (${pr.headRefOid}).`)
          await toTesting(task)
        }
        continue
      }
      const asked = comments.some((comment: { authorId?: string | null; content?: string | null }) =>
        comment.authorId === agentId &&
        (comment.content ?? '').includes(`${MERGE_APPROVAL_REQUEST} #${pr.number} ${pr.headRefOid}`))
      // A card already posted whose handover did not land (a failed PUT) is retried here.
      const owed = mergeCardHandover(full ?? {})
      if (asked && canWrite && owed && full?.assignee?.id !== owed.assigneeId) {
        await fetch(`${API}/api/v1/tasks/${task.id}`, {
          method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(owed),
        })
      }
      if (!asked) {
        if (canWrite) {
          await api.comment(task, mergeApprovalRequestComment({
            prNumber: pr.number,
            headSha: pr.headRefOid!,
            why: `[${ref}](${url}) is green, but ${verdict.why}. Option 1 lets the ship bot merge it at this commit.`,
          }))
          // ADEV-520: the card waits on the board's owner, so the task is theirs, in Ready.
          const handover = mergeCardHandover(full ?? {})
          if (handover) {
            await fetch(`${API}/api/v1/tasks/${task.id}`, {
              method: 'PUT',
              headers: { ...auth, 'Content-Type': 'application/json' },
              body: JSON.stringify(handover),
            })
          }
        }
        log(`  ${ref} asks Jon in Astrid — ${verdict.why}`)
      } else {
        log(`  ${ref} waits for Jon's answer in Astrid — ${verdict.why}`)
      }
    }

    // Tasks whose PR is no longer open: merged by the bot or a person, or closed.
    for (const task of board) {
      const named = dependabotTaskRef(task.title)
      if (!named || named.repoName !== repoName || open.has(named.number) || task.completed) continue
      if ((task.statusRole ?? '').trim().toLowerCase() === 'testing') continue // already handed to a person
      let state = ''
      try {
        state = (JSON.parse(gh(['pr', 'view', String(named.number), '--repo', repo, '--json', 'state'], readToken)) as { state?: string }).state ?? ''
      } catch {
        continue
      }
      if (state === 'OPEN') continue
      const next = dependabotTaskOnClose(state)
      if (canWrite) {
        if (next === 'testing') {
          await api.comment(task, `${repo}#${named.number} is merged; this task waits in Testing for a person.`)
          await toTesting(task)
        } else {
          await api.comment(task, `${repo}#${named.number} is ${state.toLowerCase()}, so this task is done.`)
          if (await api.complete(task)) completed.push(task.title)
        }
      } else {
        log(`  would ${next === 'testing' ? 'move to Testing' : 'complete'} "${task.title}" (${state.toLowerCase()})`)
      }
    }
  }

  // ADEV-813: this step runs after the pass that deploys, and a job-token merge starts no
  // workflow, so ask for one more pass to deploy what landed on astrid-web just now.
  // Task fc64d051: that pass continues this run's chain, so CHAIN_LIMIT still bounds it.
  if (shipPassNeeded(landed) && !options.dryRun) {
    const eventPath = process.env.GITHUB_EVENT_PATH
    const depth = nextChainDepth(eventPath && existsSync(eventPath) ? readFileSync(eventPath, 'utf8') : undefined)
    if (depth === null) {
      log('  ⚠️  not starting another ship pass: the chain is at its limit, or its depth is unreadable; the next tick deploys the astrid-web update')
    } else {
      try {
        gh(['workflow', 'run', 'agent-ship.yml', '--repo', 'Graceful-Tools/astrid-web', '--ref', 'main',
          '-f', 'dry_run=false', '-f', `chain_depth=${depth}`], dependabotGhToken('Graceful-Tools/astrid-web', process.env))
        log(`  started another ship pass (chain depth ${depth}) to deploy the astrid-web update`)
      } catch (error) {
        log(`  ⚠️  could not start another ship pass: ${(error as Error).message.split('\n')[0]}`)
      }
    }
  }

  log('')
  log(`Dependabot: landed ${landed.length ? landed.join(', ') : 'none'}; filed ${filed.length}; ` +
    `moved to Testing ${testing.length}; completed ${completed.length}.`)
}

main().catch(error => {
  console.error(`land-dependabot failed: ${(error as Error).message.split('\n')[0]}`)
  process.exit(1)
})
