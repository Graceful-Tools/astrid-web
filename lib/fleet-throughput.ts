/**
 * Fleet throughput report (ADEV-631): per board and per worker, what finished, how long Ready work
 * waited and ran, how many hours Ready work sat unclaimed, which work crossed boards, and how much
 * is waiting on Jon. Pure: the script feeds it the fleet-stats windows and each board's open
 * tasks from the API, so there is no database and no clock in here.
 *
 * Ready→Done is reported as its two halves, time to claim and time in Doing, because those are
 * the two medians the fleet-stats API exposes; their sum approximates it.
 */
import type { FleetWindowReport } from './fleet-stats'

/** The waiting-settle cron samples queue depth this often (ADEV-451). */
export const FLEET_SAMPLE_INTERVAL_MINUTES = 5

export interface ThroughputTask {
  id: string
  identifier?: string | null
  title: string
  assigneeId: string | null
  /** Ids of unfinished blocking tasks. */
  blockedBy: string[]
  /** Last change, the best age the lean task shape carries. */
  updatedAt: Date
}

export interface ThroughputBoardInput {
  name: string
  window: FleetWindowReport
  /** Worker id → display name. */
  workers: Record<string, string>
  /** Open tasks (not completed) on the board. */
  openTasks: ThroughputTask[]
}

export interface WorkerRow {
  worker: string
  completed: number
  /** Set when the worker's home board is another one; null when it is home or unknown. */
  spillFrom: string | null
}

export interface BoardThroughput {
  board: string
  completed: number
  medianTimeToClaimSeconds: number | null
  medianTimeInDoingSeconds: number | null
  sampledHours: number
  /** Hours with Ready work and nothing alive in Doing. */
  stalledHours: number
  workers: WorkerRow[]
  jonGated: { count: number; medianAgeDays: number | null }
  topBlockers: Array<{ identifier: string; title: string; daysBlocked: number }>
}

export interface ThroughputInput {
  now: Date
  jonId: string
  /** Worker id → the board it belongs to; completions elsewhere are spill. */
  homeBoardByWorker: Record<string, string>
  boards: ThroughputBoardInput[]
}

const DAY_MS = 86_400_000
const round1 = (n: number) => Math.round(n * 10) / 10

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = values.slice().sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export function buildFleetThroughput(input: ThroughputInput): BoardThroughput[] {
  return input.boards.map(board => {
    const { window } = board
    const ageDays = (task: ThroughputTask) => Math.max(0, (input.now.getTime() - task.updatedAt.getTime()) / DAY_MS)
    const jon = board.openTasks.filter(t => t.assigneeId === input.jonId)
    const medianAge = median(jon.map(ageDays))
    const sampledHours = (window.samples * FLEET_SAMPLE_INTERVAL_MINUTES) / 60

    return {
      board: board.name,
      completed: window.completedByWorker.reduce((sum, w) => sum + w.completed, 0),
      medianTimeToClaimSeconds: window.timeToClaimSeconds.median,
      medianTimeInDoingSeconds: window.timeInDoingSeconds.median,
      sampledHours: round1(sampledHours),
      stalledHours: round1(sampledHours * (window.readyWithNoLiveClaimShare ?? 0)),
      workers: window.completedByWorker.map(w => {
        const home = w.workerId ? input.homeBoardByWorker[w.workerId] : undefined
        return {
          worker: w.workerId ? board.workers[w.workerId] ?? w.workerId : 'unknown',
          completed: w.completed,
          spillFrom: home && home !== board.name ? home : null,
        }
      }),
      jonGated: { count: jon.length, medianAgeDays: medianAge === null ? null : round1(medianAge) },
      topBlockers: board.openTasks
        .filter(t => t.blockedBy.length > 0)
        .map(t => ({ identifier: t.identifier ?? t.id, title: t.title, daysBlocked: round1(ageDays(t)) }))
        .sort((a, b) => b.daysBlocked - a.daysBlocked)
        .slice(0, 3),
    }
  })
}

function duration(seconds: number | null): string {
  if (seconds === null) return 'n/a'
  if (seconds < 5400) return `${Math.round(seconds / 60)}m`
  return `${(seconds / 3600).toFixed(1)}h`
}

/** The standing comment's markdown. The heading carries the week it covers. */
export function formatFleetThroughput(rows: BoardThroughput[], weekOf: string): string {
  const lines = [`## Fleet throughput, week of ${weekOf}`, '']
  for (const row of rows) {
    lines.push(`### ${row.board}`)
    lines.push(`- Completed: **${row.completed}**; median time to claim ${duration(row.medianTimeToClaimSeconds)}, median time in Doing ${duration(row.medianTimeInDoingSeconds)}`)
    lines.push(`- Ready work with no live claim: **${row.stalledHours}h** of ${row.sampledHours}h sampled`)
    for (const w of row.workers) {
      lines.push(`  - ${w.worker}: ${w.completed}${w.spillFrom ? ` (spill from ${w.spillFrom})` : ''}`)
    }
    lines.push(`- Waiting on Jon: **${row.jonGated.count}** task(s), median age ${row.jonGated.medianAgeDays ?? 'n/a'} days`)
    if (row.topBlockers.length) {
      lines.push('- Top blockers by days blocked:')
      for (const b of row.topBlockers) lines.push(`  - ${b.identifier} ${b.title}: ${b.daysBlocked} days`)
    }
    lines.push('')
  }
  return lines.join('\n').trimEnd()
}
