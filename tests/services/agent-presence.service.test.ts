import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    agentListPresence: { findMany: vi.fn(), updateMany: vi.fn(), upsert: vi.fn() },
    task: { findFirst: vi.fn(), findMany: vi.fn() },
    taskList: { findMany: vi.fn() },
    project: { findUnique: vi.fn() },
  },
}))
vi.mock('@/lib/public-list-org-access', () => ({ getVisiblePublicWhere: vi.fn().mockResolvedValue({ privacy: 'PUBLIC' }) }))
vi.mock('@/lib/notification-store', () => ({ persistNotifications: vi.fn().mockResolvedValue(1) }))

import { loadProjectAgentRoster, notifyQuietAgents, recordAgentQueueCheck } from '@/services/agent-presence.service'
import { persistNotifications } from '@/lib/notification-store'
import { prisma } from '@/lib/prisma'

const now = new Date('2026-11-16T12:00:00.000Z')
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000)

describe('agent presence service (AWTD-1697)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(prisma.task.findFirst).mockResolvedValue({ id: 'task-1' } as never)
  })

  it('tells the list owner once about a quiet agent', async () => {
    vi.mocked(prisma.agentListPresence.findMany).mockResolvedValue([
      { id: 'p1', listId: 'l1', agentId: 'a1', lastQueueCheckAt: ago(90), lastHeartbeatAt: null, list: { ownerId: 'owner' } },
    ] as never)
    vi.mocked(prisma.agentListPresence.updateMany).mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 })

    const first = await notifyQuietAgents(now)
    const second = await notifyQuietAgents(now) // an overlapping tick lost the conditional write

    expect(first.notified).toBe(1)
    expect(second.notified).toBe(0)
    expect(persistNotifications).toHaveBeenCalledTimes(1)
    expect(persistNotifications).toHaveBeenCalledWith(expect.objectContaining({
      targets: [{ userId: 'owner', kind: 'agent_quiet' }],
    }))
  })

  it('does not notify while a fresh heartbeat covers a stale queue check', async () => {
    vi.mocked(prisma.agentListPresence.findMany).mockResolvedValue([
      { id: 'p1', listId: 'l1', agentId: 'a1', lastQueueCheckAt: ago(90), lastHeartbeatAt: ago(2), list: { ownerId: 'owner' } },
    ] as never)
    expect((await notifyQuietAgents(now)).notified).toBe(0)
    expect(persistNotifications).not.toHaveBeenCalled()
  })

  it('records a queue check only on boards the caller can read, and clears the quiet mark', async () => {
    vi.mocked(prisma.taskList.findMany).mockResolvedValue([{ id: 'l1' }] as never)
    await recordAgentQueueCheck({ agentId: 'a1', userId: 'u1', listIds: ['l1', 'stranger'], now })
    expect(prisma.agentListPresence.upsert).toHaveBeenCalledTimes(1)
    expect(prisma.agentListPresence.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { listId_agentId: { listId: 'l1', agentId: 'a1' } },
      update: { lastQueueCheckAt: now, quietNotifiedAt: null },
    }))
  })
})

describe('the agents alive in a project (ADEV-1684)', () => {
  const agent = { id: 'a1', name: 'Claude', email: 'claude@example.test', image: null }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(prisma.project.findUnique).mockResolvedValue({ ownerId: 'owner', members: [{ userId: 'member', role: 'member' }] } as never)
    vi.mocked(prisma.taskList.findMany).mockResolvedValue([{ id: 'l1' }, { id: 'l2' }] as never)
    vi.mocked(prisma.task.findMany).mockResolvedValue([])
  })

  it('says nothing to somebody who is not in the project, or when there is none', async () => {
    expect(await loadProjectAgentRoster('p1', 'stranger', now)).toBeNull()
    vi.mocked(prisma.project.findUnique).mockResolvedValue(null)
    expect(await loadProjectAgentRoster('p1', 'owner', now)).toBeNull()
    expect(prisma.agentListPresence.findMany).not.toHaveBeenCalled()
  })

  it('names an agent of two lists once, last seen when it was last on either', async () => {
    vi.mocked(prisma.agentListPresence.findMany).mockResolvedValue([
      { listId: 'l1', agentId: 'a1', agent, lastQueueCheckAt: ago(200), lastHeartbeatAt: ago(5) },
      { listId: 'l2', agentId: 'a1', agent, lastQueueCheckAt: ago(40), lastHeartbeatAt: null },
    ] as never)
    vi.mocked(prisma.task.findMany)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 't1', identifier: 'AP-1', title: 'Write', assigneeId: 'a1' }] as never)

    const roster = await loadProjectAgentRoster('p1', 'member', now)

    expect(roster?.agents).toEqual([{
      agent,
      lastQueueCheckAt: ago(40).toISOString(),
      lastHeartbeatAt: ago(5).toISOString(),
      lastSeenAt: ago(5).toISOString(),
      state: 'active',
      heldTask: { id: 't1', identifier: 'AP-1', title: 'Write' },
    }])
  })

  it('reads only this project\'s lists, and of those only the ones whose tasks the reader may see', async () => {
    vi.mocked(prisma.agentListPresence.findMany).mockResolvedValue([])
    await loadProjectAgentRoster('p1', 'member', now)
    const { where } = vi.mocked(prisma.taskList.findMany).mock.calls[0][0] as { where: { AND: object[] } }
    expect(where.AND[0]).toEqual({ projectId: 'p1' })
    expect(JSON.stringify(where.AND[1])).toContain('member')
    expect(prisma.agentListPresence.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { listId: { in: ['l1', 'l2'] } } }))
  })
})
