/**
 * Fleet heartbeat (ADEV-570): one task turns red when a worker machine stops claiming work.
 *
 * Found in the 2026-12-05 workflow review: the Windows PC's last agent commit was 2026-11-28,
 * its board had Ready work the whole time, and nobody noticed until someone looked. Each worker
 * machine works one board, so a board's claims are that machine's claims:
 * - cloud (agent-run.yml) works the web board,
 * - the second Mac (cc.astrid.fixall) works the iOS board,
 * - the Windows PC works the Windows board.
 * The second Mac's web loop (cc.astrid.fixall-mac) and spill also claim on the web board, so
 * a cloud stall shows only while the Mac is not claiming there either: the alert is for "this
 * board's work has stopped moving", which is the thing that went unnoticed.
 *
 * The rules:
 * - A worker is stalled when its board's oldest eligible Ready task has waited more than
 *   STALL_HOURS and nothing has claimed or renewed a claim on that board since STALL_HOURS ago.
 * - Eligible means what a loop would take: Ready, due, unassigned or assigned to an agent, and
 *   within the worker's capabilities (a `NEEDS:` it lacks is withheld by the queue; ADEV-1166).
 *   No eligible Ready work is idle, never stalled.
 * - A claim is a claim heartbeat: the board's agent roster (`lastHeartbeatAt`, recorded on every
 *   claim and lease renewal) or a Doing task's `claimHeartbeatAt`. A queue check alone is not
 *   one: a loop that reads the queue and cannot claim is exactly the stall to catch.
 * - One open "Worker stalled: <machine>" task per machine. A stalled run updates it; a claim
 *   after it was filed completes it.
 *
 * Waiting-since is the later of the task's `updatedAt` (as the roster's own Ready-wait flag reads
 * it) and its due date. A comment on a Ready task can reset it, which delays an alert and never
 * causes a false one.
 *
 * Pure: the script (scripts/check-fleet-heartbeat.ts) does the I/O. Board lanes are unchanged
 * (Jon, 2026-12-05).
 */
import { hasReadyStatus, isDueToStart } from '@/lib/ready-queue-scope'
import { AGENT_EXPECTED_INTERVAL_SECONDS, AGENT_MISSED_INTERVALS_BEFORE_QUIET } from '@/lib/agent-presence'
import { whyYouLine } from '@/lib/person-action'
import { CLOUD_CAPABILITIES, missingCapabilities, normalizeCapabilities, parseTaskNeeds } from '@/lib/task-needs'
import type { Board } from '../../packages/astrid-sdk/src/board'

export const STALL_HOURS = 6
const HOUR_MS = 3_600_000

export type FleetWorker = {
  board: Extract<Board, 'web' | 'ios' | 'windows'>
  machine: string
  /** The likely fixes, most likely first. Each is one line. */
  fix: string[]
  /**
   * What the worker's loop passes as `--capabilities` (ADEV-726). Tasks needing more are not its
   * work. Absent means the loop names none, so nothing is withheld (ADEV-1166).
   */
  capabilities?: readonly string[]
}

export const FLEET_WORKERS: readonly FleetWorker[] = [
  {
    board: 'web',
    machine: 'Cloud (agent-run.yml)',
    capabilities: CLOUD_CAPABILITIES,
    fix: [
      'Open the latest `agent-run.yml` runs in astrid-web Actions: a red "Check the Claude Code token" step means the token needs renewing (there is usually a renewal task already).',
      'If no run has started for hours, check that the workflow is enabled and the schedule has not been paused.',
    ],
  },
  {
    board: 'ios',
    machine: 'Second Mac (cc.astrid.fixall)',
    // Its launcher lives in astrid-ios, which this repo cannot read: unstated rather than guessed.
    fix: [
      'On the second Mac: `npm run fixall:status` in astrid-ios. A held tree lock or a dirty tree stops every tick.',
      'Read `~/Library/Logs/astrid-fixall.log` for the last ticks\' RESULT lines; `launchctl kickstart -k gui/$(id -u)/cc.astrid.fixall` restarts the job.',
      'If the Mac is asleep, off or logged out, wake it and sign in.',
    ],
  },
  {
    board: 'windows',
    machine: 'Windows PC',
    // `android` too when its toolchain is present; counting those tasks only risks a late alarm.
    capabilities: ['windows', 'node', 'cargo'],
    fix: [
      'On the Windows PC: in Task Scheduler, check that `Astrid fixall (Windows board)` is enabled and read its last run result.',
      'Read the loop\'s log in astrid-windows for the last tick; `scripts/install-fixall-task.ps1` there re-registers the task, and docs/AUTOMATION.md covers restarting it.',
      'If the PC is asleep, off or updating, wake it and sign in.',
    ],
  },
]

export function stallTitle(worker: Pick<FleetWorker, 'machine'>): string {
  return `Worker stalled: ${worker.machine}`
}

/** Keeps a stall task, which is rewritten hourly, from waking a run as an idea (ADEV-1668). */
export const STALL_WHY_YOU = whyYouLine('an agent cannot restart a worker that has stopped.')

export type BoardTask = {
  id: string
  identifier?: string | null
  title?: string | null
  /** Carries the `NEEDS:` line; the board read must ask for it (`includeDescription`). */
  description?: string | null
  statusRole?: string | null
  completed?: boolean | null
  assigneeId?: string | null
  assignee?: { isAIAgent?: boolean | null } | null
  dueDateTime?: string | null
  isAllDay?: boolean | null
  updatedAt?: string | null
  createdAt?: string | null
  claimHeartbeatAt?: string | null
}

export type RosterAgent = { lastHeartbeatAt?: string | null; lastQueueCheckAt?: string | null }
export type Roster = { agents: RosterAgent[] }

function date(value: string | null | undefined): Date | null {
  if (!value) return null
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

function newest(dates: Array<Date | null>): Date | null {
  const real = dates.filter((d): d is Date => d !== null)
  return real.length ? new Date(Math.max(...real.map(d => d.getTime()))) : null
}

function assignedToAgent(task: BoardTask): boolean {
  return task.assignee?.isAIAgent === true || (task.assigneeId ?? '').startsWith('ai-agent-')
}

/**
 * Ready, due, unassigned or an agent's, and within the worker's capabilities: the work a loop
 * would take. The agent queue withholds a task whose `NEEDS:` the caller lacks (ADEV-726), so a
 * board holding only such a task is idle to the loop and must be idle here (ADEV-1166). A worker
 * with no stated capabilities is not narrowed, as with an older loop.
 */
export function eligibleReady(tasks: BoardTask[], now: Date, capabilities?: readonly string[]): BoardTask[] {
  const have = capabilities?.length ? normalizeCapabilities(capabilities) : null
  return tasks.filter(task =>
    hasReadyStatus(task) && isDueToStart(task, now) && (!task.assigneeId || assignedToAgent(task)) &&
    (!have || missingCapabilities(parseTaskNeeds(task), have).length === 0))
}

/**
 * When a task became claimable: the later of entering Ready (`updatedAt`) and coming due. A
 * task scheduled for later had nothing to claim until its date.
 */
export function waitingSince(task: BoardTask, now: Date): Date {
  return newest([date(task.updatedAt), date(task.dueDateTime)]) ?? now
}

/** The eligible Ready task that has waited longest, or null when the board is idle. */
export function oldestEligibleReady(tasks: BoardTask[], now: Date, capabilities?: readonly string[]): BoardTask | null {
  let oldest: BoardTask | null = null
  for (const task of eligibleReady(tasks, now, capabilities)) {
    if (!oldest || waitingSince(task, now).getTime() < waitingSince(oldest, now).getTime()) oldest = task
  }
  return oldest
}

/** The newest claim or lease renewal on the board, or null when there has never been one. */
export function lastClaimAt(input: { roster: Roster; tasks: BoardTask[] }): Date | null {
  return newest([
    ...input.roster.agents.map(agent => date(agent.lastHeartbeatAt)),
    ...input.tasks.filter(task => !task.completed && task.statusRole === 'doing').map(task => date(task.claimHeartbeatAt)),
  ])
}

export function lastQueueCheckAt(roster: Roster): Date | null {
  return newest(roster.agents.map(agent => date(agent.lastQueueCheckAt)))
}

/** The open stall task for this machine, or null. */
export function openStallTask<T extends { title?: string | null; completed?: boolean | null }>(tasks: T[], worker: FleetWorker): T | null {
  const title = stallTitle(worker)
  return tasks.find(task => !task.completed && task.title === title) ?? null
}

/**
 * The open stall task wherever it lives: the home board, or the worker's own board when someone
 * moved it there (ADEV-1166). Searching only home filed a second task for ADEV-1081.
 */
export function findOpenStallTask<T extends { title?: string | null; completed?: boolean | null }>(
  homeTasks: T[],
  workerTasks: T[],
  worker: FleetWorker,
): T | null {
  return openStallTask(homeTasks, worker) ?? openStallTask(workerTasks, worker)
}

export type WorkerPlan =
  | { action: 'none'; reason: string }
  | { action: 'file' | 'update'; oldest: BoardTask; eligibleCount: number; lastClaim: Date | null }
  | { action: 'complete'; lastClaim: Date }

export function planWorker(input: {
  worker: FleetWorker
  tasks: BoardTask[]
  roster: Roster
  open: { id: string; createdAt?: string | null } | null
  now: Date
}): WorkerPlan {
  const { tasks, roster, open, now } = input
  const lastClaim = lastClaimAt({ roster, tasks })
  const filedAt = date(open?.createdAt)
  // Recovery first: any claim after the task was filed means the worker is back.
  if (open && lastClaim && filedAt && lastClaim.getTime() > filedAt.getTime()) return { action: 'complete', lastClaim }

  const limit = now.getTime() - STALL_HOURS * HOUR_MS
  const oldest = oldestEligibleReady(tasks, now, input.worker.capabilities)
  if (!oldest) return { action: 'none', reason: 'idle: no eligible Ready work' }
  if (waitingSince(oldest, now).getTime() > limit) return { action: 'none', reason: `oldest Ready work has waited under ${STALL_HOURS}h` }
  if (lastClaim && lastClaim.getTime() > limit) return { action: 'none', reason: `claimed within ${STALL_HOURS}h` }
  return { action: open ? 'update' : 'file', oldest, eligibleCount: eligibleReady(tasks, now, input.worker.capabilities).length, lastClaim }
}

function stamp(when: Date | null): string {
  return when ? `${when.toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'never'
}

export type StallTaskFields = { title: string; description: string; priority: number }

export function stallTaskFields(input: {
  worker: FleetWorker
  lastClaim: Date | null
  lastQueueCheck: Date | null
  oldestReady: { identifier?: string | null; title?: string | null; since: Date }
  eligibleCount: number
  now: Date
  runUrl: string
}): StallTaskFields {
  const { worker, lastClaim, lastQueueCheck, oldestReady } = input
  // Only a RECENT queue check says the loop is running: two missed loop intervals is "quiet"
  // by the roster's own rule, so an older one says nothing about now.
  const recentCheck = lastQueueCheck !== null &&
    input.now.getTime() - lastQueueCheck.getTime() < AGENT_EXPECTED_INTERVAL_SECONDS * AGENT_MISSED_INTERVALS_BEFORE_QUIET * 1000
  const queueNote = recentCheck
    ? 'It read its queue recently, so the loop runs but is not claiming: look at its log for the claim error.'
    : 'It has not read its queue recently either, so the loop itself is probably not running.'
  const description = [
    `**${worker.machine}** has claimed nothing for more than ${STALL_HOURS} hours while its board, ${worker.board}, has work waiting.`,
    '',
    `- **Last claim:** ${stamp(lastClaim)}`,
    `- **Last queue check:** ${stamp(lastQueueCheck)}`,
    `- **Waiting:** ${input.eligibleCount} eligible Ready task${input.eligibleCount === 1 ? '' : 's'}; the oldest, ${oldestReady.identifier ?? ''} ${oldestReady.title ?? ''}, since ${stamp(oldestReady.since)}`,
    `- **Checked:** ${stamp(input.now)}`,
    '',
    queueNote,
    '',
    STALL_WHY_YOU,
    '',
    'Likely fix:',
    ...worker.fix.map((step, index) => `${index + 1}. ${step}`),
    '',
    `This task completes itself once the worker claims again. Filed by fleet-heartbeat.yml (${input.runUrl}), ADEV-570: one task per machine, updated each hour while the stall lasts.`,
  ].join('\n')
  return { title: stallTitle(worker), description, priority: 2 }
}
