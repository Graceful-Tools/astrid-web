/**
 * ADEV-1096: Ready agent work that has waited 30 minutes with no agent run gets ONE `astrid-wake`
 * (mailbox `any`); if no run starts within 10 more minutes, ONE "Worker stalled" task is posted.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  ready: vi.fn(), presence: vi.fn(), wakeEvent: vi.fn(), stallTask: vi.fn(), list: vi.fn(),
  wake: vi.fn(), create: vi.fn(), capable: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    task: { findMany: m.ready, findFirst: m.stallTask },
    agentListPresence: { findMany: m.presence },
    taskEvent: { findFirst: m.wakeEvent },
    taskList: { findUnique: m.list },
  },
}))
vi.mock('@/lib/agent-wake', () => ({
  enrolledListIds: () => ['list-1'],
  requestAgentWake: m.wake,
  ANY_AGENT_MAILBOX: 'any',
}))
vi.mock('@/lib/agent-queue-spill', () => ({ CLOUD_CAPABILITIES: ['node', 'cargo'], withinCapabilities: m.capable }))
vi.mock('@/services/task.service', () => ({ createTaskWithSideEffects: m.create }))

import { awaitsClarification } from '@/lib/inbox-ideas'
import { planStalledWake, runStalledReadyWake } from '@/services/stalled-ready-wake.service'

const NOW = new Date('2026-12-22T12:00:00Z')
vi.useFakeTimers()
vi.setSystemTime(NOW)
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)

describe('planStalledWake (ADEV-1096)', () => {
  const base = { now: NOW, oldestReadySince: ago(31), lastRunSignalAt: ago(90), lastStalledWakeAt: null, postedSinceWake: false }
  it('wakes once Ready work has waited 30 minutes with no recent run', () => {
    expect(planStalledWake(base)).toBe('wake')
  })
  it('waits under 30 minutes', () => {
    expect(planStalledWake({ ...base, oldestReadySince: ago(29) })).toBe('none')
  })
  it('does nothing without Ready work', () => {
    expect(planStalledWake({ ...base, oldestReadySince: null })).toBe('none')
  })
  it('does nothing while a run checked the queue or claimed in the last 30 minutes', () => {
    expect(planStalledWake({ ...base, lastRunSignalAt: ago(5) })).toBe('none')
  })
  it('does not wake twice in one episode, and does not post before 10 minutes', () => {
    expect(planStalledWake({ ...base, lastStalledWakeAt: ago(5) })).toBe('none')
  })
  it('posts once when the wake started no run in 10 minutes', () => {
    expect(planStalledWake({ ...base, lastStalledWakeAt: ago(11) })).toBe('post')
    expect(planStalledWake({ ...base, lastStalledWakeAt: ago(11), postedSinceWake: true })).toBe('none')
  })
  it('wakes again when a run started after the last wake and then went quiet', () => {
    expect(planStalledWake({ ...base, lastRunSignalAt: ago(40), lastStalledWakeAt: ago(60) })).toBe('wake')
  })
})

describe('runStalledReadyWake (ADEV-1096)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    m.ready.mockResolvedValue([{ id: 't1', title: 'Fix it', description: null, updatedAt: ago(45), dueDateTime: null }])
    m.capable.mockImplementation(async (tasks: unknown[]) => tasks)
    m.presence.mockResolvedValue([{ lastQueueCheckAt: ago(90), lastHeartbeatAt: null }])
    m.wakeEvent.mockResolvedValue(null)
    m.stallTask.mockResolvedValue(null)
    m.list.mockResolvedValue({ ownerId: 'owner-1' })
    m.create.mockResolvedValue({ ok: true })
  })

  it('sends one wake to mailbox any', async () => {
    expect(await runStalledReadyWake(NOW)).toEqual({ woken: 1, posted: 0 })
    expect(m.wake).toHaveBeenCalledWith({ listId: 'list-1', mailbox: 'any', taskId: 't1', reason: 'stalled' }, null)
  })

  it('does not wake again while the earlier wake is within 10 minutes (no double wake)', async () => {
    m.wakeEvent.mockResolvedValue({ createdAt: ago(5) })
    expect(await runStalledReadyWake(NOW)).toEqual({ woken: 0, posted: 0 })
    expect(m.wake).not.toHaveBeenCalled()
  })

  it('ignores work a cloud run cannot do', async () => {
    m.capable.mockResolvedValue([])
    expect(await runStalledReadyWake(NOW)).toEqual({ woken: 0, posted: 0 })
    expect(m.wake).not.toHaveBeenCalled()
  })

  it('posts the Worker stalled task once when the wake started no run', async () => {
    m.wakeEvent.mockResolvedValue({ createdAt: ago(11) })
    expect(await runStalledReadyWake(NOW)).toEqual({ woken: 0, posted: 1 })
    expect(m.create).toHaveBeenCalledWith(expect.objectContaining({
      actorId: 'owner-1',
      input: expect.objectContaining({ title: 'Worker stalled: Cloud (agent-run.yml)', listIds: ['list-1'], assigneeId: 'owner-1' }),
    }))
    expect(m.wake).not.toHaveBeenCalled()
  })

  it('ADEV-1668: the posted task is an action for a person, not an idea to clarify', async () => {
    m.wakeEvent.mockResolvedValue({ createdAt: ago(11) })
    await runStalledReadyWake(NOW)
    const { description } = m.create.mock.calls[0][0].input
    expect(awaitsClarification({ description, comments: [] })).toBe(false)
  })

  it('does not post twice', async () => {
    m.wakeEvent.mockResolvedValue({ createdAt: ago(11) })
    m.stallTask.mockResolvedValue({ id: 'stall-1' })
    expect(await runStalledReadyWake(NOW)).toEqual({ woken: 0, posted: 0 })
    expect(m.create).not.toHaveBeenCalled()
  })
})
