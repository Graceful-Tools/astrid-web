/**
 * ADEV-503: three gaps the review of #1166 found in stuck task escalation.
 * - An escalated card moved on open boards only at the next sync: the move was never broadcast.
 * - The wake cap could escalate finished work awaiting its deploy, merge or build.
 * - Completing an escalated recurring task left the next occurrence carrying the old reason.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

const m = vi.hoisted(() => ({
  taskFindUnique: vi.fn(),
  updateMany: vi.fn(),
  commentFindMany: vi.fn(),
  commentCreate: vi.fn(),
  eventCreateMany: vi.fn(),
  notificationCreateMany: vi.fn(),
  broadcast: vi.fn(),
}))

vi.mock('@/lib/prisma', () => {
  const tx = { task: { updateMany: m.updateMany }, comment: { create: m.commentCreate } }
  return {
    prisma: {
      task: { findUnique: m.taskFindUnique, updateMany: m.updateMany },
      comment: { findMany: m.commentFindMany, create: m.commentCreate },
      taskEvent: { createMany: m.eventCreateMany },
      notification: { createMany: m.notificationCreateMany },
      $transaction: async (run: (client: typeof tx) => unknown) => run(tx),
    },
  }
})

vi.mock('@/services/task-move-broadcast', () => ({ broadcastServerTaskMove: m.broadcast }))

const capped = {
  id: 'task-1', completed: false, statusRole: 'doing', assigneeId: 'agent-1', assigneeIds: ['agent-1'],
  assignee: { isAIAgent: true }, creatorId: 'owner',
  lists: [{ ownerId: 'owner', orchestrationPolicy: null, agentClaimRequired: true, project: null }],
}

beforeEach(() => {
  vi.clearAllMocks()
  m.updateMany.mockResolvedValue({ count: 1 })
  m.commentCreate.mockResolvedValue({})
  m.eventCreateMany.mockResolvedValue({ count: 2 })
  m.notificationCreateMany.mockResolvedValue({ count: 1 })
  m.broadcast.mockResolvedValue(undefined)
})

describe('an escalation is announced to open boards (ADEV-503)', () => {
  it('broadcasts the moved task, with the agent that held it as the former assignee', async () => {
    const moved = { id: 'task-1', statusRole: null, assigneeId: 'owner' }
    m.taskFindUnique.mockResolvedValue(moved)
    const { recordEscalation } = await import('@/services/task-attention.service')

    await recordEscalation({ taskId: 'task-1', targetId: 'owner', fromStatusRole: 'doing', formerAssigneeId: 'agent-1', reason: 'agent_stalled' })

    expect(m.broadcast).toHaveBeenCalledWith(moved, 'agent-1')
  })

  it('a failed broadcast does not undo or fail the escalation', async () => {
    m.taskFindUnique.mockResolvedValue({ id: 'task-1' })
    m.broadcast.mockRejectedValue(new Error('redis down'))
    const { recordEscalation } = await import('@/services/task-attention.service')

    await expect(recordEscalation({ taskId: 'task-1', targetId: 'owner', fromStatusRole: 'doing', formerAssigneeId: 'agent-1', reason: 'agent_stalled' })).resolves.toBeUndefined()
  })
})

describe('the wake cap leaves finished work alone (ADEV-503)', () => {
  it('does not escalate a task awaiting its deploy', async () => {
    m.taskFindUnique.mockResolvedValue(capped)
    m.commentFindMany.mockResolvedValue([
      { content: 'Done.\n\nAWAITING-DEPLOY: 0be33db6e8035bd40a0efc62cd81bef93a8c5487', createdAt: new Date('2026-11-30T11:00:00Z'), systemEventType: null },
    ])
    const { escalateWakeCappedTask } = await import('@/services/task-attention.service')

    expect(await escalateWakeCappedTask('task-1')).toBe(false)
    expect(m.updateMany).not.toHaveBeenCalled()
  })

  it('still escalates a wake-capped task with no handoff', async () => {
    m.taskFindUnique.mockResolvedValue(capped)
    m.commentFindMany.mockResolvedValue([])
    const { escalateWakeCappedTask } = await import('@/services/task-attention.service')

    expect(await escalateWakeCappedTask('task-1')).toBe(true)
    expect(m.updateMany.mock.calls[0][0].data).toMatchObject({ statusRole: null, assigneeId: 'owner', attentionReason: 'agent_wake_capped' })
  })
})

describe('a recurring task rolls forward without the old attention (ADEV-503)', () => {
  it('clears the reason and its time on the next occurrence', async () => {
    prisma8.reset()
    prisma8.answer('Task.updateFirst', { id: 'task-1' })
    const { applyRepeatingTaskRollForward } = await import('@/lib/repeating-task-handler')

    await applyRepeatingTaskRollForward('task-1', {
      shouldRollForward: true, shouldTerminate: false, nextDueDate: new Date('2026-12-07T12:00:00Z'), newOccurrenceCount: 2,
    } as never)

    expect(prisma8.calls('Task.updateFirst')[0].args[0]).toMatchObject({ completed: false, attentionReason: null, attentionAt: null })
  })
})
