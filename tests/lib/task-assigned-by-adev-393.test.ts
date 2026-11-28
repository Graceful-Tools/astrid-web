/**
 * ADEV-393 — `assignedBy` / `assignedAt` on the task reads: who gave the task its CURRENT
 * assignee, read off the TaskEvent trail, so the hand-back button can return a task to an agent
 * that assigned it without a comment.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const findEvents = vi.hoisted(() => vi.fn())
const findUsers = vi.hoisted(() => vi.fn())
vi.mock('@/lib/prisma', () => ({
  prisma: {
    taskEvent: { findMany: (...a: unknown[]) => findEvents(...a) },
    user: { findMany: (...a: unknown[]) => findUsers(...a) },
  },
}))

import { loadTaskAssignments, pickAssignmentEvents, NO_ASSIGNMENT } from '@/lib/tasks/task-assigned-by'
import { shapeV1Task } from '@/lib/tasks/v1-task-shape'

const at = (iso: string) => new Date(iso)

describe('ADEV-393 pickAssignmentEvents', () => {
  it('ADEV-393: takes the newest assigned event whose `to` is the current assignee', () => {
    const picked = pickAssignmentEvents(
      [{ id: 't1', assigneeId: 'jon' }],
      [
        { taskId: 't1', actorId: 'pat', to: 'jon', createdAt: at('2026-11-01T00:00:00Z') },
        { taskId: 't1', actorId: 'ai-agent-claude', to: 'jon', createdAt: at('2026-11-03T00:00:00Z') },
        // Newer, but to someone who no longer holds it.
        { taskId: 't1', actorId: 'jon', to: 'pat', createdAt: at('2026-11-02T00:00:00Z') },
      ],
    )
    expect(picked.get('t1')).toEqual({ actorId: 'ai-agent-claude', createdAt: at('2026-11-03T00:00:00Z') })
  })

  it('ADEV-393: skips actorless (system) events and unassigned tasks', () => {
    const picked = pickAssignmentEvents(
      [{ id: 't1', assigneeId: 'jon' }, { id: 't2', assigneeId: null }],
      [
        { taskId: 't1', actorId: null, to: 'jon', createdAt: at('2026-11-03T00:00:00Z') },
        { taskId: 't2', actorId: 'pat', to: 'jon', createdAt: at('2026-11-03T00:00:00Z') },
      ],
    )
    expect(picked.size).toBe(0)
  })
})

describe('ADEV-393 loadTaskAssignments', () => {
  beforeEach(() => {
    findEvents.mockReset()
    findUsers.mockReset()
  })

  it('ADEV-393: returns the actor without an email, and the time as ISO', async () => {
    findEvents.mockResolvedValue([
      { taskId: 't1', actorId: 'ai-agent-claude', to: 'jon', createdAt: at('2026-11-03T10:00:00Z') },
    ])
    findUsers.mockResolvedValue([{ id: 'ai-agent-claude', name: 'Claude', image: null, isAIAgent: true }])

    const result = await loadTaskAssignments([{ id: 't1', assigneeId: 'jon' }])

    expect(result.get('t1')).toEqual({
      assignedBy: { id: 'ai-agent-claude', name: 'Claude', image: null, isAIAgent: true },
      assignedAt: '2026-11-03T10:00:00.000Z',
    })
    // Only assigned rows with a known actor are read, and the user select never names email.
    expect(findEvents.mock.calls[0][0].where).toEqual({
      taskId: { in: ['t1'] },
      kind: 'assigned',
      actorId: { not: null },
    })
    expect(findUsers.mock.calls[0][0].select).not.toHaveProperty('email')
  })

  it('ADEV-393: a failed read is nulls, not a failed task read', async () => {
    findEvents.mockRejectedValue(new Error('db down'))
    const result = await loadTaskAssignments([{ id: 't1', assigneeId: 'jon' }])
    expect(result.size).toBe(0)
  })

  it('ADEV-393: does not query for tasks nobody is assigned', async () => {
    const result = await loadTaskAssignments([{ id: 't1', assigneeId: null }])
    expect(result.size).toBe(0)
    expect(findEvents).not.toHaveBeenCalled()
  })
})

describe('ADEV-393 shapeV1Task carries the fields', () => {
  const row = { id: 't1', lists: [], blockedBy: [], blocks: [] } as unknown as Parameters<typeof shapeV1Task>[0]

  it('ADEV-393: null by default, present always', () => {
    const shaped = shapeV1Task(row)
    expect(shaped).toHaveProperty('assignedBy', null)
    expect(shaped).toHaveProperty('assignedAt', null)
  })

  it('ADEV-393: carries a given assignment', () => {
    const assignment = {
      assignedBy: { id: 'ai-agent-claude', name: 'Claude', image: null, isAIAgent: true },
      assignedAt: '2026-11-03T10:00:00.000Z',
    }
    expect(shapeV1Task(row, assignment)).toMatchObject(assignment)
    expect(NO_ASSIGNMENT).toEqual({ assignedBy: null, assignedAt: null })
  })
})
