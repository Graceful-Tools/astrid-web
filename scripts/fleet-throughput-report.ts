#!/usr/bin/env tsx
/**
 * Weekly fleet throughput report (ADEV-631).
 *
 *   npm run fleet:throughput [-- --task <taskId> --jon <userId>]
 *
 * Reads GET /api/v1/fleet/stats and each board's open tasks through the API (never the
 * database), builds the report (lib/fleet-throughput.ts) and, with --task, comments it on that one
 * standing task. Without --task it prints the report. One comment per week, on one task.
 */
import { loadScriptEnv } from './lib/load-env'
import { scriptClient } from './lib/script-client'
import { buildFleetThroughput, formatFleetThroughput, type ThroughputTask } from '../lib/fleet-throughput'
import type { FleetWindowReport } from '../lib/fleet-stats'

loadScriptEnv()

const BOARDS: Array<{ name: string; id: string }> = [
  { name: 'Astrid Web To-do', id: 'a623f322-4c3c-49b5-8a94-d2d9f00c82ba' },
  { name: 'Astrid iOS To-do', id: 'aa41c1a3-bd63-4c6d-9b87-42c6e0aafa36' },
]
const JON_ID = 'cmeje966q0000k1045si7zrz3'
const OPEN_TASK_LIMIT = 500

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

/** Monday of the week containing `now`, as YYYY-MM-DD (UTC). */
export function weekOf(now: Date): string {
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7))
  return monday.toISOString().slice(0, 10)
}

async function main() {
  const clientId = process.env.ASTRID_OAUTH_CLIENT_ID
  const clientSecret = process.env.ASTRID_OAUTH_CLIENT_SECRET
  if (!clientId || !clientSecret) {
    console.error('ASTRID_OAUTH_CLIENT_ID and ASTRID_OAUTH_CLIENT_SECRET are required')
    process.exit(1)
  }
  const client = scriptClient({ clientId, clientSecret })
  const now = new Date()

  const boards = []
  for (const board of BOARDS) {
    const { fleet } = (await client.getFleetStats(board.id)) as {
      fleet: { windows: FleetWindowReport[]; workers: Record<string, string> }
    }
    const window = fleet.windows.find(w => w.days === 7)
    if (!window) throw new Error(`no 7-day window for ${board.name}`)
    const { tasks } = await client.getBoardTasks({ listId: board.id, limit: OPEN_TASK_LIMIT })
    const openTasks: ThroughputTask[] = tasks.map(t => ({
      id: t.id,
      identifier: t.identifier ?? null,
      title: t.title,
      assigneeId: t.assigneeId ?? null,
      blockedBy: Array.isArray(t.blockedBy) ? (t.blockedBy as string[]) : [],
      updatedAt: new Date(t.updatedAt ?? now),
    }))
    boards.push({ name: board.name, window, workers: fleet.workers, openTasks })
  }

  const rows = buildFleetThroughput({ now, jonId: flag('jon') ?? JON_ID, homeBoardByWorker: {}, boards })
  const report = formatFleetThroughput(rows, weekOf(now))
  const taskId = flag('task') ?? process.env.ASTRID_THROUGHPUT_TASK_ID
  if (!taskId) {
    console.log(report)
    return
  }
  await client.addComment(taskId, report)
  console.log(`Posted the fleet throughput report to ${taskId}`)
}

if (process.argv[1]?.endsWith('fleet-throughput-report.ts')) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
