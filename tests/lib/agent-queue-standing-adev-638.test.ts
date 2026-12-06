/**
 * ADEV-638: the standing work list is offered only when every queue is empty, one item per poll,
 * only if the list owner created it, and within the agent's daily cap.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mockPrisma } from '@/tests/setup'
import { buildAgentQueue } from '@/lib/agent-queue'
import { standingDailyCap, standingListId } from '@/lib/agent-queue-standing'

const NOW = new Date('2026-12-06T12:00:00Z')

describe('ADEV-638 standing settings', () => {
  it('reads the list id and falls back to the default cap on a bad value', () => {
    expect(standingListId(undefined)).toBeNull()
    expect(standingListId(' abc ')).toBe('abc')
    expect(standingDailyCap(undefined)).toBe(3)
    expect(standingDailyCap('nope')).toBe(3)
    expect(standingDailyCap('-1')).toBe(3)
    expect(standingDailyCap('0')).toBe(0)
    expect(standingDailyCap('5')).toBe(5)
  })
})

describe('ADEV-638 buildAgentQueue standing', () => {
  const AGENT = { id: 'agent-claude', name: 'Claude Agent', isAIAgent: true }
  const row = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    identifier: id.toUpperCase(),
    title: 'Improve coverage',
    description: null,
    priority: 2,
    dueDateTime: null,
    isAllDay: false,
    createdAt: NOW,
    updatedAt: NOW,
    assigneeId: null,
    lists: [{ id: 'list-standing', name: 'Standing work', githubRepositoryId: null }],
    ...over,
  })
  let home: unknown[]
  let standing: unknown[]

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    vi.stubEnv('ASTRID_STANDING_LIST_ID', 'list-standing')
    home = []
    standing = []
    mockPrisma.user.findUnique.mockReset().mockResolvedValue(AGENT)
    mockPrisma.task.count.mockReset().mockResolvedValue(0)
    mockPrisma.taskList.findUnique.mockReset().mockResolvedValue({ name: 'Astrid Web To-do' })
    mockPrisma.taskList.findFirst.mockReset().mockResolvedValue({ id: 'list-standing', ownerId: 'jon' })
    mockPrisma.comment.findMany.mockReset().mockResolvedValue([])
    mockPrisma.task.findMany
      .mockReset()
      .mockImplementation(async (q: { where: { completed?: boolean; creatorId?: string; OR?: unknown[]; statusRole?: string } }) => {
        if (q.where.completed !== false) return []
        if (q.where.creatorId) return q.where.creatorId === 'jon' ? standing : []
        if (q.where.OR && !q.where.statusRole) return home
        return []
      })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  const poll = (over: Record<string, unknown> = {}) =>
    buildAgentQueue({ agent: 'claude', userId: 'user-1', listId: 'list-web', includeUnassigned: true, includeStanding: true, ...over })

  it('offers one owner-created standing item when every queue is empty', async () => {
    standing = [row('s-1'), row('s-2')]
    const result = await poll()
    expect(result.queue.map(t => t.id)).toEqual(['s-1'])
    expect(result.queue[0].board).toEqual({ listId: 'list-standing', home: false })
    expect(result.runnable.hasWork).toBe(true)
    expect(result.standing).toMatchObject({ offered: true, reason: 'offered' })
  })

  it('offers nothing while the home board has work', async () => {
    home = [{ ...row('home-1'), lists: [{ id: 'list-web', name: 'Web', githubRepositoryId: null }] }]
    standing = [row('s-1')]
    const result = await poll()
    expect(result.queue.map(t => t.id)).toEqual(['home-1'])
    expect(result.standing).toBeUndefined()
  })

  it('is off unless the caller asks', async () => {
    standing = [row('s-1')]
    const result = await poll({ includeStanding: false })
    expect(result.empty).toBe(true)
    expect(result.standing).toBeUndefined()
  })

  it('stops at the daily cap', async () => {
    standing = [row('s-1')]
    mockPrisma.task.count.mockResolvedValue(3)
    const result = await poll()
    expect(result.empty).toBe(true)
    expect(result.standing).toMatchObject({ offered: false, reason: 'dailyCap', takenToday: 3, cap: 3 })
  })

  it('offers nothing when the caller is not on the standing list', async () => {
    standing = [row('s-1')]
    mockPrisma.taskList.findFirst.mockResolvedValue(null)
    const result = await poll()
    expect(result.empty).toBe(true)
    expect(result.standing).toMatchObject({ reason: 'notOnBoard' })
  })

  it('is silent when no standing list is configured', async () => {
    vi.stubEnv('ASTRID_STANDING_LIST_ID', '')
    const result = await poll()
    expect(result.empty).toBe(true)
    expect(result.standing).toMatchObject({ reason: 'notConfigured' })
  })
})
