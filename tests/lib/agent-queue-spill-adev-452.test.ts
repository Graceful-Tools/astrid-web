/**
 * ADEV-452: an idle device takes work from other boards.
 *
 * Home work comes first. A later board's work is offered only when home is idle, the other board's
 * oldest eligible Ready task has waited past the threshold, and the task's needs fit the caller.
 * A single-board caller gets exactly today's response.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mockPrisma } from '@/tests/setup'
import { buildAgentQueue } from '@/lib/agent-queue'
import {
  judgeSpillBoard,
  normalizeCapabilities,
  parseTaskNeeds,
  spillSettingFor,
} from '@/lib/agent-queue-spill'

const NOW = new Date('2026-11-29T12:00:00Z')
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000)

describe('ADEV-452 parseTaskNeeds', () => {
  it('reads the older markers as one declared set', () => {
    expect(parseTaskNeeds({ title: '[mac] fix widget' })).toEqual(['xcode'])
    expect(parseTaskNeeds({ title: '[needs-mac] fix widget' })).toEqual(['xcode'])
    expect(parseTaskNeeds({ title: 'plain' }, true)).toEqual(['xcode'])
    expect(parseTaskNeeds({ title: '[core] new rule' })).toEqual(['cargo'])
    expect(parseTaskNeeds({ title: 'x', description: 'a\nLONG-RUN: 3h\nb' })).toEqual(['long-run'])
  })

  it('reads the new declarations and treats no declaration as no needs', () => {
    expect(parseTaskNeeds({ title: '[needs:Android, node] x' }).sort()).toEqual(['android', 'node'])
    expect(parseTaskNeeds({ title: 'x', description: 'Intro\nNEEDS: prod-read, cargo' }).sort()).toEqual(['cargo', 'prod-read'])
    expect(parseTaskNeeds({ title: 'Fix the thing', description: null })).toEqual([])
  })

  it('lets mac stand for xcode', () => {
    expect(normalizeCapabilities(['mac']).has('xcode')).toBe(true)
  })
})

describe('ADEV-452 spillSettingFor', () => {
  it('defaults to on at 45 minutes, and a typo never turns it off', () => {
    expect(spillSettingFor('b', undefined)).toEqual({ enabled: true, thresholdMinutes: 45 })
    expect(spillSettingFor('b', '{not json')).toEqual({ enabled: true, thresholdMinutes: 45 })
  })

  it('reads a per-board override', () => {
    const env = JSON.stringify({ b: { enabled: false }, c: { thresholdMinutes: 90 } })
    expect(spillSettingFor('b', env).enabled).toBe(false)
    expect(spillSettingFor('c', env)).toEqual({ enabled: true, thresholdMinutes: 90 })
  })
})

describe('ADEV-452 judgeSpillBoard', () => {
  const board = { listId: 'ios', listName: 'Astrid iOS To-do', homeListName: 'Astrid Web To-do' }
  const setting = { enabled: true, thresholdMinutes: 45 }
  const cand = (id: string, waited: number, title = 'Do it') => ({
    id,
    title,
    description: null,
    createdAt: minutesAgo(waited),
    updatedAt: minutesAgo(waited),
  })

  it('withholds work that has waited less than the threshold', () => {
    const { verdict, offeredIds } = judgeSpillBoard({ board, candidates: [cand('a', 10)], capabilities: new Set(), setting, now: NOW })
    expect(verdict).toMatchObject({ offered: false, reason: 'belowThreshold', oldestWaitMinutes: 10, thresholdMinutes: 45 })
    expect(offeredIds).toEqual([])
  })

  it('offers work past the threshold', () => {
    const { verdict, offeredIds } = judgeSpillBoard({ board, candidates: [cand('a', 50), cand('b', 5)], capabilities: new Set(), setting, now: NOW })
    expect(verdict).toMatchObject({ offered: true, reason: 'offered' })
    expect(offeredIds).toEqual(['a', 'b'])
  })

  it('withholds tasks whose needs the caller lacks, and says which', () => {
    const { verdict, offeredIds } = judgeSpillBoard({
      board,
      candidates: [cand('mac', 90, '[mac] widget')],
      capabilities: new Set(['node']),
      setting,
      now: NOW,
    })
    expect(verdict).toMatchObject({ offered: false, reason: 'needsExceedCapabilities', withheld: [{ id: 'mac', missing: ['xcode'] }] })
    expect(offeredIds).toEqual([])
  })

  it('a task the caller cannot take does not open the board for fresher ones', () => {
    const { verdict, offeredIds } = judgeSpillBoard({
      board,
      candidates: [cand('old-mac', 120, '[mac] widget'), cand('new', 5)],
      capabilities: new Set(),
      setting,
      now: NOW,
    })
    expect(verdict.reason).toBe('belowThreshold')
    expect(offeredIds).toEqual([])
  })

  it('offers a task whose needs the caller has', () => {
    const { offeredIds } = judgeSpillBoard({
      board,
      candidates: [cand('core', 60, '[core] rule')],
      capabilities: new Set(['cargo']),
      setting,
      now: NOW,
    })
    expect(offeredIds).toEqual(['core'])
  })

  it('never moves core work onto or off the Windows board', () => {
    const { verdict } = judgeSpillBoard({
      board: { listId: 'win', listName: 'Astrid Windows To-do', homeListName: 'Astrid Web To-do' },
      candidates: [cand('core', 120, '[core] rule')],
      capabilities: new Set(['cargo']),
      setting,
      now: NOW,
    })
    expect(verdict).toMatchObject({ offered: false, reason: 'needsExceedCapabilities', withheld: [{ id: 'core', missing: ['not-across-windows'] }] })
  })

  it('honours a board with spill turned off', () => {
    const { verdict } = judgeSpillBoard({ board, candidates: [cand('a', 99)], capabilities: new Set(), setting: { enabled: false, thresholdMinutes: 45 }, now: NOW })
    expect(verdict.reason).toBe('spillDisabled')
  })
})

describe('ADEV-452 buildAgentQueue spill', () => {
  const AGENT = { id: 'agent-claude', name: 'Claude Agent', isAIAgent: true }
  const row = (id: string, listId: string, over: Record<string, unknown> = {}) => ({
    id,
    identifier: id.toUpperCase(),
    title: 'Fix the thing',
    description: null,
    priority: 2,
    dueDateTime: null,
    isAllDay: false,
    createdAt: minutesAgo(120),
    updatedAt: minutesAgo(120),
    assigneeId: null,
    lists: [{ id: listId, name: listId, githubRepositoryId: null }],
    ...over,
  })

  let home: unknown[]
  let spill: unknown[]

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    home = []
    spill = []
    mockPrisma.user.findUnique.mockReset().mockResolvedValue(AGENT)
    mockPrisma.task.count.mockReset().mockResolvedValue(0)
    mockPrisma.taskList.findUnique.mockReset().mockResolvedValue({ name: 'Astrid Web To-do' })
    mockPrisma.taskList.findFirst.mockReset().mockImplementation(async (q: { where: { id: string } }) => ({ id: q.where.id, name: 'Astrid iOS To-do' }))
    mockPrisma.comment.findMany.mockReset().mockResolvedValue([])
    mockPrisma.task.findMany.mockReset().mockImplementation(async (q: { where: { statusRole?: string; completed?: boolean; OR?: unknown[]; lists?: { some?: { id?: string } } } }) => {
      if (q.where.completed !== false) return []
      // The spill read names the board at the top level; the home read is the assigned/unassigned OR.
      if (q.where.statusRole === 'ready' && q.where.lists?.some?.id === 'list-ios') return spill
      if (q.where.OR && !q.where.statusRole) return home
      return []
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  const poll = (over: Record<string, unknown> = {}) =>
    buildAgentQueue({ agent: 'claude', userId: 'user-1', listId: 'list-web', includeUnassigned: true, spillListIds: ['list-ios'], capabilities: ['node'], ...over })

  it('returns home work first and does not even read the other board', async () => {
    home = [row('home-1', 'list-web')]
    spill = [row('ios-1', 'list-ios')]
    const result = await poll()
    expect(result.queue.map(t => t.id)).toEqual(['home-1'])
    expect(result.queue[0].board).toEqual({ listId: 'list-web', home: true })
    expect(result.spill?.boards).toMatchObject([{ listId: 'list-ios', offered: false, reason: 'homeHasWork' }])
    expect(mockPrisma.taskList.findFirst).not.toHaveBeenCalled()
  })

  it('offers the other board when home is idle and its work has waited past the threshold', async () => {
    spill = [row('ios-1', 'list-ios')]
    const result = await poll()
    expect(result.empty).toBe(false)
    expect(result.runnable).toMatchObject({ hasWork: true, reasons: ['ready'] })
    expect(result.queue.map(t => t.id)).toEqual(['ios-1'])
    expect(result.queue[0].board).toEqual({ listId: 'list-ios', home: false })
    expect(result.spill?.boards).toMatchObject([{ listId: 'list-ios', offered: true, reason: 'offered' }])
  })

  it('ADEV-658: checks the spill board with the shared read helper, so a project-access member is offered it', async () => {
    spill = [row('ios-1', 'list-ios')]
    await poll()
    const where = JSON.stringify(mockPrisma.taskList.findFirst.mock.calls[0][0].where)
    expect(where).toContain('"project":{"ownerId":"user-1"}')
    expect(where).toContain('"project":{"members":{"some":{"userId":"user-1"}}}')
  })

  it('withholds spill while the other board is younger than the threshold, and says why', async () => {
    spill = [row('ios-1', 'list-ios', { createdAt: minutesAgo(5), updatedAt: minutesAgo(5) })]
    const result = await poll()
    expect(result.empty).toBe(true)
    expect(result.queue).toEqual([])
    expect(result.spill?.boards).toMatchObject([{ reason: 'belowThreshold', thresholdMinutes: 45 }])
  })

  it('withholds a task whose needs the caller lacks', async () => {
    spill = [row('ios-1', 'list-ios', { title: '[mac] widget' })]
    const result = await poll()
    expect(result.queue).toEqual([])
    expect(result.spill?.boards[0]).toMatchObject({ reason: 'needsExceedCapabilities', withheld: [{ id: 'ios-1', missing: ['xcode'] }] })
  })

  it('treats a NEEDS-MAC comment as an xcode need', async () => {
    spill = [row('ios-1', 'list-ios')]
    mockPrisma.comment.findMany.mockResolvedValue([{ taskId: 'ios-1', content: 'NEEDS-MAC: a simulator', createdAt: minutesAgo(90), authorId: 'agent' }])
    const result = await poll()
    expect(result.queue).toEqual([])
    expect(result.spill?.boards[0].reason).toBe('needsExceedCapabilities')
  })

  it('offers an xcode task to a caller that has xcode', async () => {
    spill = [row('ios-1', 'list-ios', { title: '[mac] widget' })]
    const result = await poll({ capabilities: ['xcode'] })
    expect(result.queue.map(t => t.id)).toEqual(['ios-1'])
  })

  it('does not offer work when home has only attention', async () => {
    spill = [row('ios-1', 'list-ios')]
    mockPrisma.task.findMany.mockImplementation(async (q: { where: { comments?: unknown; statusRole?: string; completed?: boolean; lists?: { some?: { id?: string } } } }) => {
      if (q.where.comments) {
        return [{
          id: 'att', identifier: 'A', title: 'asked', statusRole: 'doing', completed: false, completedAt: null,
          comments: [{ id: 'c', content: 'please look', createdAt: minutesAgo(3), updatedAt: minutesAgo(3), authorId: 'human', author: { id: 'human', name: 'Jon', isAIAgent: false } }],
        }]
      }
      if (q.where.lists?.some?.id === 'list-ios' && q.where.statusRole === 'ready') return spill
      return []
    })
    const result = await poll()
    expect(result.attention.tasks).toHaveLength(1)
    expect(result.queue).toEqual([])
    expect(result.spill?.boards[0].reason).toBe('homeHasWork')
  })

  it('a single-board caller gets exactly today\'s response', async () => {
    home = [row('home-1', 'list-web')]
    const result = await buildAgentQueue({ agent: 'claude', userId: 'user-1', listId: 'list-web', includeUnassigned: true })
    expect(result.spill).toBeUndefined()
    expect(result.queue[0].board).toBeUndefined()
  })

  it('refuses spill boards without a home board', async () => {
    await expect(buildAgentQueue({ agent: 'claude', userId: 'user-1', spillListIds: ['list-ios'] })).rejects.toThrow(/home board/)
  })
})
