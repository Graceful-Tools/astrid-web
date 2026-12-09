import { describe, it, expect, vi, beforeEach } from 'vitest'

const { commentCreate, taskUpdateMany } = vi.hoisted(() => ({
  commentCreate: vi.fn(),
  taskUpdateMany: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: { comment: { create: commentCreate }, task: { updateMany: taskUpdateMany } },
}))

import { postClaimOriginComment } from '@/services/agent-claim-origin.service'
import { v1TaskWorkingPatch } from '@/lib/tasks/v1-task-working'
import { shapeV1ListPageTask } from '@/lib/tasks/v1-task-shape'

describe('ADEV-733 claim origin is stored at claim time', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-09T06:00:00.000Z'))
    vi.clearAllMocks()
    commentCreate.mockResolvedValue({ id: 'comment-1' })
    taskUpdateMany.mockResolvedValue({ count: 1 })
  })

  it('stores device, session, url and the pickup comment id on the task', async () => {
    await postClaimOriginComment({
      taskId: 't1',
      agentId: 'ai-agent-claude',
      origin: {
        device: 'cloud',
        session: 'run 4775',
        sessionUrl: 'https://github.com/Graceful-Tools/astrid-web/actions/runs/4775',
      },
    })
    expect(taskUpdateMany).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: expect.objectContaining({
        claimDevice: 'cloud',
        claimSession: 'run 4775',
        claimSessionUrl: 'https://github.com/Graceful-Tools/astrid-web/actions/runs/4775',
        claimCommentId: 'comment-1',
        claimStartedAt: expect.any(Date),
      }),
    })
  })

  it('still records the claim time when the claim named no device or session', async () => {
    await postClaimOriginComment({ taskId: 't1', agentId: 'ai-agent-claude', origin: {} })
    expect(commentCreate).not.toHaveBeenCalled()
    expect(taskUpdateMany.mock.calls[0][0].data).toMatchObject({ claimDevice: null, claimCommentId: null })
  })

  it('never throws when the write fails', async () => {
    taskUpdateMany.mockRejectedValue(new Error('db down'))
    await expect(
      postClaimOriginComment({ taskId: 't1', agentId: 'a', origin: { device: 'cloud' } }),
    ).resolves.toBeUndefined()
  })
})

describe('ADEV-733 the list shaper serves working and drops the stored columns', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-09T06:00:00.000Z'))
  })
  const row = {
    id: 't1',
    statusRole: 'doing',
    completed: false,
    assignee: { name: 'Claude Agent', isAIAgent: true },
    claimDevice: 'cloud',
    claimSession: null,
    claimSessionUrl: null,
    claimCommentId: 'comment-1',
    claimStartedAt: new Date('2026-12-09T05:00:00.000Z'),
    claimHeartbeatAt: new Date('2026-12-09T05:01:00.000Z'),
    claimLeaseExpiresAt: new Date('2100-01-01T00:00:00.000Z'),
    lists: [],
  }

  it('adds working and removes claimDevice and friends', () => {
    const shaped = shapeV1ListPageTask(row) as Record<string, unknown>
    expect(shaped.working).toMatchObject({ device: 'cloud', commentId: 'comment-1', live: true })
    for (const key of ['claimDevice', 'claimSession', 'claimSessionUrl', 'claimCommentId', 'claimStartedAt']) {
      expect(shaped).not.toHaveProperty(key)
    }
  })

  it('leaves working off a task nobody is working', () => {
    const shaped = shapeV1ListPageTask({ ...row, statusRole: 'ready', claimStartedAt: null })
    expect(shaped).not.toHaveProperty('working')
    expect(v1TaskWorkingPatch({ ...row, statusRole: 'ready' })).toEqual({})
  })
})
