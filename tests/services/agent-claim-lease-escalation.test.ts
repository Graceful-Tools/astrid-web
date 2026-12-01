/**
 * Stuck task escalation (docs/specs/STUCK_TASK_ESCALATION.md): the lease sweep. The first
 * expired lease returns the task to Ready; the second, with no person's word in between, moves
 * it to the Inbox, assigned to the board's escalation target, with the reason on the row.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EXPIRED_LEASE_MARKER } from '@/lib/task-attention'

const m = vi.hoisted(() => ({
  findMany: vi.fn(),
  commentFindMany: vi.fn(),
  updateMany: vi.fn(),
  commentCreate: vi.fn(),
  eventCreateMany: vi.fn(),
  notificationCreateMany: vi.fn(),
}))

vi.mock('@/lib/prisma', () => {
  const tx = { task: { updateMany: m.updateMany }, comment: { create: m.commentCreate } }
  return {
    prisma: {
      task: { findMany: m.findMany, updateMany: m.updateMany },
      comment: { findMany: m.commentFindMany, create: m.commentCreate },
      taskEvent: { createMany: m.eventCreateMany },
      notification: { createMany: m.notificationCreateMany },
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
const earlierExpiry = { content: `${EXPIRED_LEASE_MARKER}.`, createdAt: new Date('2026-11-30T11:00:00.000Z'), systemEventType: null, authorId: null, author: null }

beforeEach(() => {
  vi.clearAllMocks()
  m.findMany.mockResolvedValue([row])
  m.updateMany.mockResolvedValue({ count: 1 })
  m.commentCreate.mockResolvedValue({})
  m.eventCreateMany.mockResolvedValue({ count: 2 })
  m.notificationCreateMany.mockResolvedValue({ count: 1 })
})

describe('expired leases escalate a task that keeps stalling', () => {
  it('the first expiry goes back to Ready, as before', async () => {
    m.commentFindMany.mockResolvedValue([])
    const { expireAgentClaimLeases } = await import('@/services/agent-claim-lease.service')

    expect(await expireAgentClaimLeases({ now: NOW })).toEqual({ scanned: 1, released: 1, cleared: 0, escalated: 0 })
    expect(m.updateMany.mock.calls[0][0].data).toMatchObject({ statusRole: 'ready', assigneeId: null, assigneeIds: [] })
    expect(m.updateMany.mock.calls[0][0].data).not.toHaveProperty('attentionReason')
    expect(m.commentCreate.mock.calls[0][0].data.content).toContain(EXPIRED_LEASE_MARKER)
  })

  it('the second goes to the Inbox for the list owner, with the reason, a comment and a trail', async () => {
    m.commentFindMany.mockResolvedValue([earlierExpiry])
    const { expireAgentClaimLeases } = await import('@/services/agent-claim-lease.service')

    expect(await expireAgentClaimLeases({ now: NOW })).toEqual({ scanned: 1, released: 0, cleared: 0, escalated: 1 })
    const write = m.updateMany.mock.calls[0][0]
    // Still conditional on the lease read: a heartbeat that lands first wins.
    expect(write.where).toMatchObject({ id: 'task-1', statusRole: 'doing', assigneeId: 'agent-1', claimLeaseExpiresAt: EXPIRED })
    expect(write.data).toMatchObject({
      statusRole: null, assigneeId: 'owner', assigneeIds: ['owner'],
      claimLeaseExpiresAt: null, claimHolderId: null,
      attentionReason: 'agent_stalled', attentionAt: NOW,
    })
    expect(m.commentCreate.mock.calls[0][0].data.content).toMatch(/^🙋 Moved to the Inbox: .*2 times in a row/)
    // The assignment is recorded as the agent's, so "Reply, Reassign & Ready" sends it back to that agent.
    expect(m.eventCreateMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ kind: 'status_changed', from: 'doing', to: null, actorType: 'system' }),
      expect.objectContaining({ kind: 'assigned', actorId: 'agent-1', from: 'agent-1', to: 'owner' }),
    ])
    expect(m.notificationCreateMany.mock.calls[0][0].data[0]).toMatchObject({ userId: 'owner', taskId: 'task-1' })
  })

  it("a person's comment since the last expiry means it retries once more", async () => {
    m.commentFindMany.mockResolvedValue([
      earlierExpiry,
      { content: 'Try again with the new token.', createdAt: new Date('2026-11-30T11:30:00.000Z'), systemEventType: null, authorId: 'owner', author: { isAIAgent: false } },
    ])
    const { expireAgentClaimLeases } = await import('@/services/agent-claim-lease.service')

    expect((await expireAgentClaimLeases({ now: NOW })).released).toBe(1)
  })

  it('a heartbeat that renews the lease before the write leaves the task alone', async () => {
    m.commentFindMany.mockResolvedValue([earlierExpiry])
    m.updateMany.mockResolvedValue({ count: 0 })
    const { expireAgentClaimLeases } = await import('@/services/agent-claim-lease.service')

    expect((await expireAgentClaimLeases({ now: NOW })).escalated).toBe(0)
    expect(m.commentCreate).not.toHaveBeenCalled()
    expect(m.eventCreateMany).not.toHaveBeenCalled()
  })
})
