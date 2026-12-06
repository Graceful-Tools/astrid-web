import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildFleetThroughput, formatFleetThroughput, type ThroughputInput } from '@/lib/fleet-throughput'
import type { FleetWindowReport } from '@/lib/fleet-stats'

const now = new Date('2026-12-06T12:00:00Z')
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000)
const window: FleetWindowReport = {
  days: 7,
  samples: 120,
  readyWithNoLiveClaimShare: 0.25,
  claims: 5,
  timeToClaimSeconds: { median: 600, p90: 3600 },
  timeInDoingSeconds: { median: 7200, p90: 9000 },
  completedByWorker: [
    { workerId: 'w1', completed: 3 },
    { workerId: 'ios1', completed: 1 },
  ],
}

const input: ThroughputInput = {
  now,
  jonId: 'jon',
  homeBoardByWorker: { w1: 'Web', ios1: 'iOS' },
  boards: [
    {
      name: 'Web',
      window,
      workers: { w1: 'Claude (cloud)', ios1: 'Claude (Mac)' },
      openTasks: [
        { id: 't1', identifier: 'ADEV-1', title: 'a', assigneeId: 'jon', blockedBy: [], updatedAt: daysAgo(2) },
        { id: 't2', identifier: 'ADEV-2', title: 'b', assigneeId: 'jon', blockedBy: [], updatedAt: daysAgo(6) },
        { id: 't3', identifier: 'ADEV-3', title: 'c', assigneeId: null, blockedBy: ['x'], updatedAt: daysAgo(9) },
        { id: 't4', identifier: 'ADEV-4', title: 'd', assigneeId: null, blockedBy: ['x'], updatedAt: daysAgo(1) },
      ],
    },
  ],
}

describe('fleet throughput aggregation (ADEV-631)', () => {
  beforeAll(() => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
  })
  afterAll(() => {
    vi.useRealTimers()
  })
  const [row] = buildFleetThroughput(input)

  it('counts completions, flags spill, and splits Ready to Done into its halves', () => {
    expect(row.completed).toBe(4)
    expect(row.medianTimeToClaimSeconds).toBe(600)
    expect(row.medianTimeInDoingSeconds).toBe(7200)
    expect(row.workers).toEqual([
      { worker: 'Claude (cloud)', completed: 3, spillFrom: null },
      { worker: 'Claude (Mac)', completed: 1, spillFrom: 'iOS' },
    ])
  })

  it('turns samples into stalled hours', () => {
    expect(row.sampledHours).toBe(10)
    expect(row.stalledHours).toBe(2.5)
  })

  it('counts Jon-gated tasks with their median age', () => {
    expect(row.jonGated).toEqual({ count: 2, medianAgeDays: 4 })
  })

  it('ranks the top blockers by days blocked', () => {
    expect(row.topBlockers.map(b => b.identifier)).toEqual(['ADEV-3', 'ADEV-4'])
  })

  it('formats one report headed by the week', () => {
    const text = formatFleetThroughput([row], '2026-11-30')
    expect(text).toContain('## Fleet throughput, week of 2026-11-30')
    expect(text).toContain('Waiting on Jon: **2**')
  })
})
