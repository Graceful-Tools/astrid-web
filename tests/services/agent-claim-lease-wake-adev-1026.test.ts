/** ADEV-1026: a task a lapsed lease returns to Ready wakes a run, as a manual move to Ready does. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  findMany: vi.fn(),
  commentFindMany: vi.fn(),
  updateMany: vi.fn(),
  commentCreate: vi.fn(),
  wake: vi.fn(),
}))

vi.mock('@/lib/agent-wake', () => ({ wakeAgentsForTaskWrite: m.wake }))
vi.mock('@/lib/prisma', () => {
  const tx = { task: { updateMany: m.updateMany }, comment: { create: m.commentCreate } }
  return {
    prisma: {
      task: { findMany: m.findMany, updateMany: m.updateMany },
      comment: { findMany: m.commentFindMany, create: m.commentCreate },
      $transaction: async (run: (client: typeof tx) => unknown) => run(tx),
    },
  }
})

const NOW = new Date('2026-11-30T12:00:00.000Z')
const EXPIRED = new Date('2026-11-30T11:55:00.000Z')
const row = {
  id: 'task-1', statusRole: 'doing', completed: false, assigneeId: 'agent-1', assigneeIds: ['agent-1'],
  updatedAt: EXPIRED, claimLeaseExpiresAt: EXPIRED, claimHeartbeatAt: new Date('2026-11-30T11:40:00.000Z'),
  claimHolderId: 'agent-1', claimWorkerId: null, creatorId: 'owner',
  lists: [{ ownerId: 'owner', orchestrationPolicy: null, agentClaimRequired: true, project: null }],
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.clearAllMocks()
  m.findMany.mockResolvedValue([row])
  m.commentFindMany.mockResolvedValue([])
  m.commentCreate.mockResolvedValue({})
})

describe('ADEV-1026 expired lease wakes a run', () => {
  it('wakes for a task released to Ready', async () => {
    m.updateMany.mockResolvedValue({ count: 1 })
    const { expireAgentClaimLeases } = await import('@/services/agent-claim-lease.service')

    expect((await expireAgentClaimLeases({ now: NOW })).released).toBe(1)
    expect(m.wake).toHaveBeenCalledTimes(1)
    expect(m.wake.mock.calls[0][0]).toMatchObject({
      before: { id: 'task-1', statusRole: 'doing' },
      after: { id: 'task-1', statusRole: 'ready', completed: false },
    })
  })

  it('does not wake when a heartbeat won the race', async () => {
    m.updateMany.mockResolvedValue({ count: 0 })
    const { expireAgentClaimLeases } = await import('@/services/agent-claim-lease.service')

    expect((await expireAgentClaimLeases({ now: NOW })).released).toBe(0)
    expect(m.wake).not.toHaveBeenCalled()
  })
})
