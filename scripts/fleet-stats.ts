#!/usr/bin/env tsx
/**
 * Fleet stats for the Web and iOS boards (ADEV-451).
 *
 *   npm run fleet:stats [-- --list <boardId> ...]
 *
 * Reads GET /api/v1/fleet/stats, never the database. Queue depth is sampled every five minutes
 * by the waiting-settle cron; claims are replayed from the task event trail.
 */
import { loadScriptEnv } from './lib/load-env'
import { scriptClient } from './lib/script-client'
import type { FleetWindowReport } from '../lib/fleet-stats'

loadScriptEnv()

const BOARDS: Array<{ name: string; id: string }> = [
  { name: 'Astrid Web To-do', id: 'a623f322-4c3c-49b5-8a94-d2d9f00c82ba' },
  { name: 'Astrid iOS To-do', id: 'aa41c1a3-bd63-4c6d-9b87-42c6e0aafa36' },
]

export function formatSeconds(value: number | null): string {
  if (value === null) return 'n/a'
  if (value < 90) return `${value}s`
  if (value < 5400) return `${Math.round(value / 60)}m`
  return `${(value / 3600).toFixed(1)}h`
}

export function formatWindow(window: FleetWindowReport, workers: Record<string, string>): string[] {
  const share = window.readyWithNoLiveClaimShare === null ? 'n/a' : `${Math.round(window.readyWithNoLiveClaimShare * 100)}%`
  const done = window.completedByWorker.length
    ? window.completedByWorker.map(w => `${w.workerId ? workers[w.workerId] ?? w.workerId : 'unknown'}: ${w.completed}`).join(', ')
    : 'none'
  return [
    `  last ${window.days} days (${window.samples} samples, ${window.claims} claims)`,
    `    time to claim   median ${formatSeconds(window.timeToClaimSeconds.median)}, p90 ${formatSeconds(window.timeToClaimSeconds.p90)}`,
    `    time in Doing   median ${formatSeconds(window.timeInDoingSeconds.median)}, p90 ${formatSeconds(window.timeInDoingSeconds.p90)}`,
    `    Ready with no live claim: ${share} of samples`,
    `    completed per worker: ${done}`,
  ]
}

async function main() {
  const clientId = process.env.ASTRID_OAUTH_CLIENT_ID
  const clientSecret = process.env.ASTRID_OAUTH_CLIENT_SECRET
  if (!clientId || !clientSecret) {
    console.error('ASTRID_OAUTH_CLIENT_ID and ASTRID_OAUTH_CLIENT_SECRET are required')
    process.exit(1)
  }
  const flagged = process.argv.slice(2).flatMap((arg, i, all) => (all[i - 1] === '--list' ? [arg] : []))
  const boards = flagged.length ? flagged.map(id => ({ name: id, id })) : BOARDS
  const client = scriptClient({ clientId, clientSecret })

  for (const board of boards) {
    const { fleet } = (await client.getFleetStats(board.id)) as {
      fleet: { windows: FleetWindowReport[]; workers: Record<string, string> }
    }
    console.log(board.name)
    for (const window of fleet.windows) console.log(formatWindow(window, fleet.workers).join('\n'))
  }
}

if (process.argv[1]?.endsWith('fleet-stats.ts')) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
