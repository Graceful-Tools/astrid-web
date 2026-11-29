/**
 * Fleet stats (ADEV-451): how often a board's queue backs up while its workers sit idle, how
 * long a Ready task waits for a claim, and who did the work.
 *
 * Two inputs, both counts and ids with no task text. A *sample* (services/fleet-stats.service.ts,
 * every waiting-settle tick) is the board's queue depth at an instant. A *claim* is replayed from
 * the `TaskEvent` trail, which already records every lane move, assignment and completion, so no
 * second write path can drift from it. Pure: no database, no clock.
 */

export const FLEET_REPORT_WINDOW_DAYS = [7, 30] as const
export type FleetWindowDays = (typeof FLEET_REPORT_WINDOW_DAYS)[number]

/** Samples older than this are deleted by the sampler. */
export const FLEET_SAMPLE_RETENTION_DAYS = 90

/** An `assigned` event this close to a move into Doing is the claim's own assignment. */
const CLAIM_ASSIGN_WINDOW_MS = 10_000

export interface SampleTask {
  id: string
  statusRole: string | null
  completed: boolean
  assigneeId: string | null
  claimLeaseExpiresAt: Date | null
  /** When the task entered Ready; null when unknown (falls back to createdAt). */
  readySince: Date | null
  createdAt: Date
  awaitingHandoff: boolean
}

export interface BoardSampleCounts {
  readyUnassigned: number
  /** Ready tasks assigned to someone, by assignee id. */
  readyByAssignee: Record<string, number>
  /** Seconds the longest-waiting Ready task has waited; null with nothing Ready. */
  oldestReadyAgeSeconds: number | null
  /** Doing with a lease that has not run out. */
  doingLeased: number
  /** Doing and finished, waiting for its deploy or merge. */
  doingAwaitingDeploy: number
  /** Doing, no live lease, not awaiting a deploy: work in progress with no heartbeat to prove it. */
  doingOther: number
}

/** The counts one sample records for a board. */
export function countBoardSample(tasks: SampleTask[], now: Date): BoardSampleCounts {
  const counts: BoardSampleCounts = {
    readyUnassigned: 0,
    readyByAssignee: {},
    oldestReadyAgeSeconds: null,
    doingLeased: 0,
    doingAwaitingDeploy: 0,
    doingOther: 0,
  }
  for (const task of tasks) {
    if (task.completed) continue
    if (task.statusRole === 'ready') {
      if (task.assigneeId) counts.readyByAssignee[task.assigneeId] = (counts.readyByAssignee[task.assigneeId] ?? 0) + 1
      else counts.readyUnassigned += 1
      const since = (task.readySince ?? task.createdAt).getTime()
      const age = Math.max(0, Math.round((now.getTime() - since) / 1000))
      counts.oldestReadyAgeSeconds = Math.max(counts.oldestReadyAgeSeconds ?? 0, age)
    } else if (task.statusRole === 'doing') {
      if (task.awaitingHandoff) counts.doingAwaitingDeploy += 1
      else if (task.claimLeaseExpiresAt && task.claimLeaseExpiresAt.getTime() > now.getTime()) counts.doingLeased += 1
      else counts.doingOther += 1
    }
  }
  return counts
}

export interface FleetEvent {
  taskId: string
  kind: string
  from: unknown
  to: unknown
  actorId: string | null
  createdAt: Date
}

export interface FleetClaim {
  taskId: string
  claimerId: string | null
  claimedAt: Date
  /** Seconds from entering Ready to the claim; null when the task did not come from Ready. */
  timeToClaimSeconds: number | null
  leftDoingAt: Date | null
  /** Seconds in Doing; null while the task is still there. */
  timeInDoingSeconds: number | null
}

export interface FleetCompletion {
  taskId: string
  workerId: string | null
  completedAt: Date
}

/**
 * Replay one board's events into claims and completions. A task born into Ready starts its clock
 * at `createdAt`. Events need not be sorted.
 */
export function replayFleetEvents(
  tasks: Array<{ id: string; createdAt: Date; bornReady: boolean }>,
  events: FleetEvent[],
): { claims: FleetClaim[]; completions: FleetCompletion[] } {
  const claims: FleetClaim[] = []
  const completions: FleetCompletion[] = []
  const byTask = new Map<string, FleetEvent[]>()
  for (const event of events) {
    const list = byTask.get(event.taskId) ?? []
    list.push(event)
    byTask.set(event.taskId, list)
  }

  for (const task of tasks) {
    const trail = (byTask.get(task.id) ?? []).slice().sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    let readySince: Date | null = task.bornReady ? task.createdAt : null
    let assignee: string | null = null
    let open: FleetClaim | null = null

    const close = (at: Date) => {
      if (!open) return
      open.leftDoingAt = at
      open.timeInDoingSeconds = Math.max(0, Math.round((at.getTime() - open.claimedAt.getTime()) / 1000))
      open = null
    }

    for (const event of trail) {
      const at = event.createdAt
      if (event.kind === 'assigned') assignee = typeof event.to === 'string' ? event.to : null
      else if (event.kind === 'unassigned') assignee = null
      else if (event.kind === 'status_changed' || event.kind === 'unblocked') {
        const to = event.to ?? null
        if (event.from === 'doing' && to !== 'doing') close(at)
        if (to === 'ready') readySince = at
        else if (to === 'doing' && event.from !== 'doing') {
          const near = trail.find(e =>
            e.kind === 'assigned' && Math.abs(e.createdAt.getTime() - at.getTime()) <= CLAIM_ASSIGN_WINDOW_MS)
          const claimerId = typeof near?.to === 'string' ? near.to : assignee ?? event.actorId
          const claim: FleetClaim = {
            taskId: task.id,
            claimerId,
            claimedAt: at,
            timeToClaimSeconds: readySince ? Math.max(0, Math.round((at.getTime() - readySince.getTime()) / 1000)) : null,
            leftDoingAt: null,
            timeInDoingSeconds: null,
          }
          claims.push(claim)
          open = claim
          readySince = null
        } else readySince = null
      } else if (event.kind === 'completed') {
        close(at)
        completions.push({ taskId: task.id, workerId: assignee ?? event.actorId, completedAt: at })
        readySince = null
      } else if (event.kind === 'reopened') {
        readySince = at
      }
    }
  }
  return { claims, completions }
}

/** Nearest-rank percentile of `values` (p in 0..1); null when empty. */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null
  const sorted = values.slice().sort((a, b) => a - b)
  const rank = Math.max(1, Math.ceil(p * sorted.length))
  return sorted[Math.min(sorted.length, rank) - 1]
}

export interface FleetSampleRow {
  sampledAt: Date
  readyUnassigned: number
  readyAssigned: number
  doingLeased: number
  doingOther: number
}

export interface FleetWindowReport {
  days: FleetWindowDays
  samples: number
  /** Share of samples with Ready work and nothing alive in Doing; null with no samples. */
  readyWithNoLiveClaimShare: number | null
  claims: number
  timeToClaimSeconds: { median: number | null; p90: number | null }
  timeInDoingSeconds: { median: number | null; p90: number | null }
  /** Completions per worker (agent or user id), most first. */
  completedByWorker: Array<{ workerId: string | null; completed: number }>
}

export function computeFleetWindow(input: {
  days: FleetWindowDays
  now: Date
  samples: FleetSampleRow[]
  claims: FleetClaim[]
  completions: FleetCompletion[]
}): FleetWindowReport {
  const since = input.now.getTime() - input.days * 86_400_000
  const samples = input.samples.filter(s => s.sampledAt.getTime() >= since)
  const claims = input.claims.filter(c => c.claimedAt.getTime() >= since)
  const completions = input.completions.filter(c => c.completedAt.getTime() >= since)

  const starved = samples.filter(s => s.readyUnassigned + s.readyAssigned > 0 && s.doingLeased + s.doingOther === 0).length
  const ttc = claims.map(c => c.timeToClaimSeconds).filter((v): v is number => v !== null)
  const tid = claims.map(c => c.timeInDoingSeconds).filter((v): v is number => v !== null)
  const perWorker = new Map<string | null, number>()
  for (const c of completions) perWorker.set(c.workerId, (perWorker.get(c.workerId) ?? 0) + 1)

  return {
    days: input.days,
    samples: samples.length,
    readyWithNoLiveClaimShare: samples.length ? starved / samples.length : null,
    claims: claims.length,
    timeToClaimSeconds: { median: percentile(ttc, 0.5), p90: percentile(ttc, 0.9) },
    timeInDoingSeconds: { median: percentile(tid, 0.5), p90: percentile(tid, 0.9) },
    completedByWorker: [...perWorker.entries()]
      .map(([workerId, completed]) => ({ workerId, completed }))
      .sort((a, b) => b.completed - a.completed),
  }
}
