#!/usr/bin/env npx tsx
/**
 * The hourly fleet heartbeat (ADEV-570). fleet-heartbeat.yml runs it. For each worker machine
 * it reads that machine's board (resolved by name, never a stored id) and the board's agent
 * roster, then files, updates or completes one "Worker stalled: <machine>" task on the home
 * board, assigned to that board's owner. The decisions live in scripts/lib/fleet-heartbeat.ts.
 *
 * Reads and writes go through the API, never the database.
 *
 * Inputs (environment): ASTRID_OAUTH_CLIENT_ID, ASTRID_OAUTH_CLIENT_SECRET
 *
 * Usage: npx tsx scripts/check-fleet-heartbeat.ts --list <homeBoardId> --run-url <url> [--dry-run]
 */
import { loadScriptEnv } from './lib/load-env'
import { scriptApiOrigin, scriptClient } from './lib/script-client'
import { findBoardList } from './lib/board-by-name'
import { resolveAgentAuthorId } from './lib/agent-author'
import {
  FLEET_WORKERS,
  type BoardTask,
  type Roster,
  lastQueueCheckAt,
  findOpenStallTask,
  planWorker,
  stallTaskFields,
  waitingSince,
} from './lib/fleet-heartbeat'

loadScriptEnv()

const OPEN_TASK_LIMIT = 500

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

async function main() {
  const homeListId = arg('--list')
  const runUrl = arg('--run-url') ?? '(run URL unknown)'
  const dryRun = process.argv.includes('--dry-run')
  if (!homeListId) throw new Error('Usage: check-fleet-heartbeat.ts --list <homeBoardId> --run-url <url> [--dry-run]')

  const clientId = process.env.ASTRID_OAUTH_CLIENT_ID
  const clientSecret = process.env.ASTRID_OAUTH_CLIENT_SECRET
  if (!clientId || !clientSecret) throw new Error('ASTRID_OAUTH_CLIENT_ID / ASTRID_OAUTH_CLIENT_SECRET are not set')
  const client = scriptClient({ clientId, clientSecret })
  const origin = scriptApiOrigin()
  const token = await client.accessToken()
  const headers = { 'X-OAuth-Token': token, 'Content-Type': 'application/json' }
  // Signed as claude (AWTD-1311): a stall task is the fleet's report, not the owner's own write.
  const aiAgentId = await resolveAgentAuthorId({ mailbox: 'claude', accessToken: token, apiBase: origin, warn: message => console.log(message) })
  const signed = aiAgentId ? { aiAgentId } : {}

  const listsBody = await client.getLists()
  const lists = ((listsBody as { lists?: unknown[] })?.lists ?? listsBody) as Array<{ id: string; ownerId?: string }>
  const ownerId = (Array.isArray(lists) ? lists : []).find(list => list.id === homeListId)?.ownerId
  if (!ownerId) throw new Error('Home board owner not found; cannot assign a stall task')
  const { tasks: homeTasks, meta: homeMeta } = await client.getBoardTasks({ listId: homeListId, limit: OPEN_TASK_LIMIT })
  // A truncated read could miss an open stall task (and file a second) or the overdue work
  // (and call a stalled worker idle), so a partial board is refused, never decided on.
  if ((homeMeta?.total ?? 0) > OPEN_TASK_LIMIT) throw new Error(`home board has ${homeMeta?.total} open tasks, more than the ${OPEN_TASK_LIMIT} read`)

  const now = new Date()
  let failures = 0
  let stalled = 0
  for (const worker of FLEET_WORKERS) {
    try {
      const listId = findBoardList(listsBody, worker.board).id
      // The description carries the `NEEDS:` line that withholds work from this worker (ADEV-1166).
      const { tasks, meta } = await client.getBoardTasks({ listId, limit: OPEN_TASK_LIMIT, includeDescription: true })
      if ((meta?.total ?? 0) > OPEN_TASK_LIMIT) throw new Error(`${meta?.total} open tasks, more than the ${OPEN_TASK_LIMIT} read; not deciding on a partial board`)
      const rosterResponse = await fetch(`${origin}/api/v1/lists/${encodeURIComponent(listId)}/agents`, { headers })
      if (!rosterResponse.ok) throw new Error(`reading the agent roster failed: HTTP ${rosterResponse.status}`)
      const roster = ((await rosterResponse.json()) as { roster?: Roster }).roster ?? { agents: [] }
      // Home first, then the worker's own board: someone may have moved the task there (ADEV-1166).
      const open = findOpenStallTask(homeTasks, tasks, worker)
      // When the stall began; updatedAt (the last hourly update) if the lean list omits createdAt.
      const filedAt = typeof open?.createdAt === 'string' ? open.createdAt : open?.updatedAt ?? null
      const filed = open ? { id: open.id, createdAt: filedAt } : null
      const plan = planWorker({ worker, tasks: tasks as BoardTask[], roster, open: filed, now })

      if (plan.action === 'none') {
        console.log(`${worker.machine}: ok (${plan.reason})${open ? `; ${open.identifier ?? open.id} stays open` : ''}`)
        continue
      }
      if (plan.action === 'complete') {
        console.log(`${worker.machine}: claimed again at ${plan.lastClaim.toISOString()}; completing ${open?.identifier ?? open?.id}`)
        if (dryRun || !open) continue
        await client.addComment(open.id, `Claimed again at ${plan.lastClaim.toISOString()}, so this stall is over. Closed by fleet-heartbeat.yml (${runUrl}).`, signed)
        const done = await fetch(`${origin}/api/v1/tasks/${encodeURIComponent(open.id)}`, {
          method: 'PUT', headers, body: JSON.stringify({ completed: true, ...signed }),
        })
        if (!done.ok) throw new Error(`completing the stall task failed: HTTP ${done.status}`)
        continue
      }

      stalled += 1
      const fields = stallTaskFields({
        worker,
        lastClaim: plan.lastClaim,
        lastQueueCheck: lastQueueCheckAt(roster),
        oldestReady: { identifier: plan.oldest.identifier, title: plan.oldest.title, since: waitingSince(plan.oldest, now) },
        eligibleCount: plan.eligibleCount,
        now,
        runUrl,
      })
      console.log(`${worker.machine}: STALLED, last claim ${plan.lastClaim?.toISOString() ?? 'never'}; ${plan.action === 'file' ? 'filing' : `updating ${open?.identifier ?? open?.id}`}`)
      if (dryRun) continue
      const response = plan.action === 'update' && open
        ? await fetch(`${origin}/api/v1/tasks/${encodeURIComponent(open.id)}`, {
            method: 'PUT', headers, body: JSON.stringify({ description: fields.description, ...signed }),
          })
        : await fetch(`${origin}/api/v1/tasks`, {
            method: 'POST', headers,
            body: JSON.stringify({ ...fields, listIds: [homeListId], assigneeId: ownerId, statusRole: null, dueDateTime: now.toISOString(), ...signed }),
          })
      if (!response.ok) throw new Error(`${plan.action === 'file' ? 'filing' : 'updating'} the stall task failed: HTTP ${response.status}`)
    } catch (error) {
      failures += 1
      console.error(`${worker.machine}: ${error instanceof Error ? error.message : error}`)
    }
  }
  // The task is the alert. Only a failed read or write turns the run red, so an hourly run does
  // not send a failure email every hour of a stall it has already filed.
  console.log(`${stalled} stalled worker${stalled === 1 ? '' : 's'}, ${failures} failure${failures === 1 ? '' : 's'}`)
  process.exit(failures > 0 ? 1 : 0)
}

main().catch(error => {
  console.error(`check-fleet-heartbeat failed: ${error instanceof Error ? error.message : error}`)
  process.exit(1)
})
