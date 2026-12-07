import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    agentListPresence: { findMany: vi.fn() },
    task: { findMany: vi.fn() },
    taskEvent: { findMany: vi.fn() },
    comment: { findMany: vi.fn() },
    fleetSample: { create: vi.fn(), deleteMany: vi.fn() },
  },
}))

import { sampleFleetBoards } from '@/services/fleet-stats.service'
import { prisma } from '@/lib/prisma'

const now = new Date('2026-11-29T12:00:00.000Z')
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000)

describe('fleet sampler (ADEV-451)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(prisma.fleetSample.deleteMany).mockResolvedValue({ count: 2 } as never)
  })

  it('records one counts-only row per agent board and prunes past retention', async () => {
    vi.mocked(prisma.agentListPresence.findMany).mockResolvedValue([{ listId: 'web' }] as never)
    vi.mocked(prisma.task.findMany).mockResolvedValue([
      { id: 'r1', statusRole: 'ready', completed: false, assigneeId: null, claimLeaseExpiresAt: null, createdAt: ago(900) },
      { id: 'r2', statusRole: 'ready', completed: false, assigneeId: 'claude', claimLeaseExpiresAt: null, createdAt: ago(5000) },
      { id: 'd1', statusRole: 'doing', completed: false, assigneeId: 'claude', claimLeaseExpiresAt: new Date(now.getTime() + 60_000), createdAt: ago(5000) },
      { id: 'd2', statusRole: 'doing', completed: false, assigneeId: 'claude', claimLeaseExpiresAt: null, createdAt: ago(5000) },
    ] as never)
    // r2 went Ready 300s ago, so the oldest wait is r1's 900s from creation.
    vi.mocked(prisma.taskEvent.findMany).mockResolvedValue([
      { taskId: 'r2', kind: 'status_changed', to: 'ready', createdAt: ago(300) },
    ] as never)
    vi.mocked(prisma.comment.findMany).mockResolvedValue([
      { taskId: 'd2', content: 'AWAITING-DEPLOY: abc123', createdAt: ago(100), systemEventType: null },
    ] as never)

    const report = await sampleFleetBoards(now)

    expect(report).toEqual({ boards: 1, recorded: 1, pruned: 2 })
    expect(prisma.fleetSample.create).toHaveBeenCalledWith({
      data: {
        listId: 'web',
        sampledAt: now,
        readyUnassigned: 1,
        readyByAssignee: { claude: 1 },
        oldestReadyAgeSeconds: 900,
        doingLeased: 1,
        doingAwaitingDeploy: 1,
        doingOther: 0,
      },
    })
    const cutoff = vi.mocked(prisma.fleetSample.deleteMany).mock.calls[0][0] as { where: { sampledAt: { lt: Date } } }
    expect(cutoff.where.sampledAt.lt.toISOString()).toBe('2026-08-31T12:00:00.000Z')
  })

  it('ADEV-659: samples only boards polled or heartbeat within 7 days', async () => {
    vi.mocked(prisma.agentListPresence.findMany).mockResolvedValue([] as never)
    await sampleFleetBoards(now)
    const query = vi.mocked(prisma.agentListPresence.findMany).mock.calls[0][0] as {
      where: { OR: Array<Record<string, { gte: Date }>> }
    }
    // 8 days stale is before the cutoff, 6 days is after it.
    const cutoff = query.where.OR[0].lastQueueCheckAt.gte
    expect(cutoff.toISOString()).toBe('2026-11-22T12:00:00.000Z')
    expect(query.where.OR[1].lastHeartbeatAt.gte).toEqual(cutoff)
    expect(ago(8 * 86400) < cutoff).toBe(true)
    expect(ago(6 * 86400) >= cutoff).toBe(true)
  })

  it('ADEV-659: loads only the marker-relevant comments of Doing tasks', async () => {
    vi.mocked(prisma.agentListPresence.findMany).mockResolvedValue([{ listId: 'web' }] as never)
    vi.mocked(prisma.task.findMany).mockResolvedValue([
      { id: 'd1', statusRole: 'doing', completed: false, assigneeId: 'claude', claimLeaseExpiresAt: null, createdAt: ago(5000) },
    ] as never)
    vi.mocked(prisma.comment.findMany).mockResolvedValue([
      { taskId: 'd1', content: 'AWAITING-DEPLOY: abc123', createdAt: ago(100), systemEventType: null },
    ] as never)

    await sampleFleetBoards(now)

    const { where } = vi.mocked(prisma.comment.findMany).mock.calls[0][0] as {
      where: { taskId: unknown; OR: Array<Record<string, unknown>> }
    }
    expect(where.taskId).toEqual({ in: ['d1'] })
    const contents = JSON.stringify(where.OR)
    expect(contents).toContain('awaiting-deploy:')
    expect(contents).toContain('awaiting-merge:')
    expect(contents).toContain('COMPLETED')
    expect(contents).toContain('Released from Doing')
    expect(prisma.fleetSample.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ doingAwaitingDeploy: 1 }) }),
    )
  })

  it('records nothing without an agent board', async () => {
    vi.mocked(prisma.agentListPresence.findMany).mockResolvedValue([] as never)
    expect(await sampleFleetBoards(now)).toMatchObject({ boards: 0, recorded: 0 })
    expect(prisma.fleetSample.create).not.toHaveBeenCalled()
  })
})
