import { describe, expect, it } from 'vitest'
import {
  computeFleetWindow,
  countBoardSample,
  percentile,
  replayFleetEvents,
  type FleetEvent,
  type SampleTask,
} from '@/lib/fleet-stats'

const t0 = new Date('2026-11-29T12:00:00Z')
const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000)
const ev = (taskId: string, kind: string, seconds: number, from: unknown, to: unknown, actorId: string | null = null): FleetEvent =>
  ({ taskId, kind, from, to, actorId, createdAt: at(seconds) })

describe('fleet stats sampler counts (ADEV-451)', () => {
  const base = { completed: false, assigneeId: null, claimLeaseExpiresAt: null, readySince: null, awaitingHandoff: false }
  it('counts a seeded board', () => {
    const now = at(1000)
    const tasks: SampleTask[] = [
      { ...base, id: 'r1', statusRole: 'ready', createdAt: at(0), readySince: at(400) },
      { ...base, id: 'r2', statusRole: 'ready', createdAt: at(100), assigneeId: 'claude' },
      { ...base, id: 'r3', statusRole: 'ready', createdAt: at(0), assigneeId: 'claude' },
      { ...base, id: 'd1', statusRole: 'doing', createdAt: at(0), claimLeaseExpiresAt: at(2000) },
      { ...base, id: 'd2', statusRole: 'doing', createdAt: at(0), claimLeaseExpiresAt: at(500) },
      { ...base, id: 'd3', statusRole: 'doing', createdAt: at(0), awaitingHandoff: true },
      { ...base, id: 'w', statusRole: 'waiting', createdAt: at(0) },
      { ...base, id: 'x', statusRole: 'ready', createdAt: at(0), completed: true },
    ]
    expect(countBoardSample(tasks, now)).toEqual({
      readyUnassigned: 1,
      readyByAssignee: { claude: 2 },
      oldestReadyAgeSeconds: 1000,
      doingLeased: 1,
      doingAwaitingDeploy: 1,
      doingOther: 1,
    })
  })

  it('has no oldest age with nothing Ready', () => {
    expect(countBoardSample([], t0).oldestReadyAgeSeconds).toBeNull()
  })
})

describe('fleet claim replay', () => {
  it('measures time to claim, time in Doing and the completing worker', () => {
    const tasks = [{ id: 'a', createdAt: at(0), bornReady: false }]
    const { claims, completions } = replayFleetEvents(tasks, [
      ev('a', 'status_changed', 100, null, 'ready'),
      ev('a', 'status_changed', 400, 'ready', 'doing', 'owner'),
      ev('a', 'assigned', 401, null, 'claude'),
      ev('a', 'completed', 1000, false, true, 'claude'),
    ])
    expect(claims).toHaveLength(1)
    expect(claims[0]).toMatchObject({ claimerId: 'claude', timeToClaimSeconds: 300, timeInDoingSeconds: 600 })
    expect(completions).toEqual([{ taskId: 'a', workerId: 'claude', completedAt: at(1000) }])
  })

  it('starts the clock at creation for a task born Ready, and closes Doing when released', () => {
    const { claims } = replayFleetEvents([{ id: 'b', createdAt: at(0), bornReady: true }], [
      ev('b', 'status_changed', 50, 'ready', 'doing'),
      ev('b', 'status_changed', 150, 'doing', 'ready'),
      ev('b', 'status_changed', 200, 'ready', 'doing'),
    ])
    expect(claims.map(c => c.timeToClaimSeconds)).toEqual([50, 50])
    expect(claims[0].timeInDoingSeconds).toBe(100)
    expect(claims[1].timeInDoingSeconds).toBeNull()
  })

  it('leaves time to claim unknown when Doing came from Inbox', () => {
    const { claims } = replayFleetEvents([{ id: 'c', createdAt: at(0), bornReady: false }], [
      ev('c', 'status_changed', 50, null, 'doing'),
    ])
    expect(claims[0].timeToClaimSeconds).toBeNull()
  })
})

describe('fleet window report', () => {
  it('takes nearest-rank percentiles', () => {
    expect(percentile([], 0.5)).toBeNull()
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.5)).toBe(5)
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9)
  })

  it('shares starved samples and honours the window', () => {
    const now = at(0)
    const day = 86_400_000
    const sample = (ageMs: number, ready: number, doing: number) => ({
      sampledAt: new Date(now.getTime() - ageMs), readyUnassigned: ready, readyAssigned: 0, doingLeased: doing, doingOther: 0,
    })
    const report = computeFleetWindow({
      days: 7,
      now,
      samples: [sample(day, 1, 0), sample(2 * day, 1, 1), sample(3 * day, 0, 0), sample(20 * day, 1, 0)],
      claims: [],
      completions: [
        { taskId: 'a', workerId: 'claude', completedAt: new Date(now.getTime() - day) },
        { taskId: 'b', workerId: 'claude', completedAt: new Date(now.getTime() - 2 * day) },
        { taskId: 'c', workerId: 'codex', completedAt: new Date(now.getTime() - 3 * day) },
        { taskId: 'd', workerId: 'codex', completedAt: new Date(now.getTime() - 20 * day) },
      ],
    })
    expect(report.samples).toBe(3)
    expect(report.readyWithNoLiveClaimShare).toBeCloseTo(1 / 3)
    expect(report.completedByWorker).toEqual([
      { workerId: 'claude', completed: 2 },
      { workerId: 'codex', completed: 1 },
    ])
  })
})
