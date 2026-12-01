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
 * - a major, 0.x-minor or workflow update that is green gets a board task (Doing, assigned to the
 *   claude agent) carrying the Astrid merge card. The board owner's "1 — Land it" at the current
 *   head lands it on a later tick (personApprovedMerge, the same check web PRs use);
 * - every open `[dependabot]` task whose PR has merged or closed is completed.
 *
 * Writes to the sibling repos use ASTRID_SIBLING_GH_TOKEN (an Agent CI app token minted by
 * agent-ship.yml). Without it the run only reads and reports.
 *
 * Usage:
 *   npx tsx scripts/land-dependabot.ts --list-id <boardId> --repo Graceful-Tools/astrid-windows \
 *     [--repo Graceful-Tools/astrid-ios ...] [--dry-run] [--max-land 1]
 */

import { execFileSync } from 'child_process'
import { loadScriptEnv } from './lib/load-env'
import { resolveAgentAuthorId } from './lib/agent-author'
import { boardTasksUrl } from './lib/board-read-url'
import { SweepApi } from './lib/sweep-api'
import { mergeApprovalRequestComment, personApprovedMerge, MERGE_APPROVAL_REQUEST } from './lib/cloud-handoff'
import {
  dependabotTaskDescription,
  dependabotTaskRef,
  dependabotTaskTitle,
  dependabotVerdict,
  findDependabotTask,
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

function gh(args: string[]): string {
  const token = process.env.ASTRID_SIBLING_GH_TOKEN
  return execFileSync('gh', args, {
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, ...(token ? { GH_TOKEN: token } : {}) },
  }).toString()
}

function checksOf(repo: string, number: number): Array<{ name: string; bucket: string }> {
  let raw = '[]'
  try {
    raw = gh(['pr', 'checks', String(number), '--repo', repo, '--json', 'name,bucket'])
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
  const canWrite = Boolean(process.env.ASTRID_SIBLING_GH_TOKEN) && !options.dryRun
  if (!process.env.ASTRID_SIBLING_GH_TOKEN) log('  (no ASTRID_SIBLING_GH_TOKEN: reading and reporting only)')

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
    if (!canWrite) {
      log(`  would land ${ref} (${pr.title})`)
      return false
    }
    try {
      gh(['pr', 'merge', String(pr.number), '--repo', repo, '--squash', '--match-head-commit', pr.headRefOid!])
    } catch (error) {
      let state = ''
      try {
        state = (JSON.parse(gh(['pr', 'view', String(pr.number), '--repo', repo, '--json', 'state'])) as { state?: string }).state ?? ''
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
    let prs: DependabotPullRequest[] = []
    try {
      prs = JSON.parse(gh(['pr', 'list', '--repo', repo, '--state', 'open', '--author', 'app/dependabot', '--limit', '50',
        '--json', 'number,title,body,headRefName,headRefOid,baseRefName,isDraft,isCrossRepository,mergeStateStatus,author,files,url']))
    } catch (error) {
      log(`  ⚠️  ${repo}: could not list PRs: ${(error as Error).message.split('\n')[0]}`)
      continue
    }
    const open = new Set(prs.map(pr => pr.number))
    let landedHere = 0

    for (const listed of prs) {
      const pr: DependabotPullRequest & { url?: string } = { ...listed, checks: checksOf(repo, listed.number) }
      const ref = `${repo}#${pr.number}`
      const url = pr.url ?? `https://github.com/${repo}/pull/${pr.number}`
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
            if (await api.complete(existing)) completed.push(existing.title)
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
        if (pr.mergeStateStatus !== 'CLEAN') {
          log(`  ${ref} is approved but its merge state is ${pr.mergeStateStatus}`)
        } else if (merge(repo, pr)) {
          landedHere++
          await api.comment(task, `✅ Approved in Astrid; the ship bot landed ${ref} (${pr.headRefOid}).`)
          if (await api.complete(task)) completed.push(task.title)
        }
        continue
      }
      const asked = comments.some((comment: { authorId?: string | null; content?: string | null }) =>
        comment.authorId === agentId &&
        (comment.content ?? '').includes(`${MERGE_APPROVAL_REQUEST} #${pr.number} ${pr.headRefOid}`))
      if (!asked) {
        if (canWrite) {
          // The card must come from the task's assignee: keep the claude agent on it.
          if (full?.assignee?.id !== agentId) {
            await fetch(`${API}/api/v1/tasks/${task.id}`, {
              method: 'PUT',
              headers: { ...auth, 'Content-Type': 'application/json' },
              body: JSON.stringify({ assigneeId: agentId, statusRole: 'doing', aiAgentId: agentId }),
            })
          }
          await api.comment(task, mergeApprovalRequestComment({
            prNumber: pr.number,
            headSha: pr.headRefOid!,
            why: `[${ref}](${url}) is green, but ${verdict.why}. Option 1 lets the ship bot merge it at this commit.`,
          }))
          // ADEV-520: the task now waits on the owner's tap, so it goes to them, in Ready.
          const ownerId = (full?.lists ?? []).map((list: { ownerId?: string | null }) => list.ownerId).find(Boolean)
          if (ownerId) {
            await fetch(`${API}/api/v1/tasks/${task.id}`, {
              method: 'PUT',
              headers: { ...auth, 'Content-Type': 'application/json' },
              body: JSON.stringify({ assigneeId: ownerId, statusRole: 'ready', aiAgentId: agentId }),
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
      let state = ''
      try {
        state = (JSON.parse(gh(['pr', 'view', String(named.number), '--repo', repo, '--json', 'state'])) as { state?: string }).state ?? ''
      } catch {
        continue
      }
      if (state === 'OPEN') continue
      if (canWrite) {
        await api.comment(task, `${repo}#${named.number} is ${state.toLowerCase()}, so this task is done.`)
        if (await api.complete(task)) completed.push(task.title)
      } else {
        log(`  would complete "${task.title}" (${state.toLowerCase()})`)
      }
    }
  }

  log('')
  log(`Dependabot: landed ${landed.length ? landed.join(', ') : 'none'}; filed ${filed.length}; completed ${completed.length}.`)
}

main().catch(error => {
  console.error(`land-dependabot failed: ${(error as Error).message.split('\n')[0]}`)
  process.exit(1)
})
