/**
 * ADEV-697 (web half of ADEV-694) — a saved filter takes people as members.
 *
 * Task aa4e7eb0 (2026-09-13) refused everyone but AI agents, because each person saw the
 * results of their own filters, so sharing one promised nothing. With a list default view a
 * member sees the list's default filters, so the refusal is gone.
 *
 * What replaces it is the other half of the rule: sharing a view never shares a task. A saved
 * filter applies its filters to the tasks the viewer can already see, so membership of one
 * grants access to no task.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as listPermissions from '@/lib/list-permissions'
import { applyVirtualListFilter } from '@/lib/virtual-list-utils'

describe('the saved-filter member refusal is gone (ADEV-697)', () => {
  it('no longer exports the rule or its message', () => {
    expect('canUserBeAddedAsMember' in listPermissions).toBe(false)
    expect('SAVED_FILTER_MEMBER_ERROR' in listPermissions).toBe(false)
    expect('isSavedFilterList' in listPermissions).toBe(false)
  })
})

describe('addListMember on a saved filter (ADEV-697)', () => {
  beforeEach(() => vi.resetModules())

  const holdsTasks = vi.fn()

  async function load() {
    holdsTasks.mockResolvedValue(null)
    vi.doMock('@/lib/prisma', () => ({
      prisma: { listMember: { create: vi.fn() }, taskList: { findFirst: holdsTasks } },
    }))
    vi.doMock('@/lib/list-member-operations', () => ({
      invalidateMemberCache: vi.fn(),
      invalidateMemberCaches: vi.fn(),
    }))
    vi.doMock('@/lib/sse-utils', () => ({ broadcastToUsers: vi.fn() }))
    vi.doMock('@/lib/list-member-utils', () => ({ getListMemberIds: () => [] }))

    const service = await import('@/services/list-member.service')
    const { prisma } = await import('@/lib/prisma')
    return { service, prisma: vi.mocked(prisma, true) }
  }

  const savedFilter = { id: 'vl-1', name: 'Due soon', isVirtual: true }
  const actor = { id: 'owner-1', name: 'Jon' }

  it('adds a person to a saved filter', async () => {
    const { service, prisma } = await load()

    await service.addListMember({
      list: savedFilter,
      member: { id: 'person-1', email: 'p@example.com', isAIAgent: false },
      role: 'member',
      actor,
    })

    expect(prisma.listMember.create).toHaveBeenCalledWith({
      data: { listId: 'vl-1', userId: 'person-1', role: 'member' },
    })
  })

  it('adds one when the caller did not say whether the member is an agent', async () => {
    const { service, prisma } = await load()

    await service.addListMember({
      list: savedFilter,
      member: { id: 'person-1', email: 'p@example.com' },
      role: 'member',
      actor,
    })

    expect(prisma.listMember.create).toHaveBeenCalledTimes(1)
  })

  it('refuses a saved filter that still has tasks connected (a populated list converted to one)', async () => {
    const { service, prisma } = await load()
    holdsTasks.mockResolvedValue({ id: 'vl-1' })

    await expect(
      service.addListMember({
        list: savedFilter,
        member: { id: 'person-1', email: 'p@example.com' },
        role: 'member',
        actor,
      })
    ).rejects.toBeInstanceOf(service.SavedFilterHoldsTasksError)

    expect(holdsTasks).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'vl-1', isVirtual: true, tasks: { some: {} } } })
    )
    expect(prisma.listMember.create).not.toHaveBeenCalled()
  })
})

describe('a saved filter does not open its project (ADEV-697)', () => {
  it('leaves saved filters out of the sibling lists that grant status-list access', () => {
    const where = listPermissions.listVisibilityWhere('person-1', { includePublic: false })
    const statusClause = where.OR.find(clause => clause.listType === 'status') as {
      project: { lists: { some: Record<string, unknown> } }
    }
    expect(statusClause.project.lists.some.isVirtual).toEqual({ not: true })
    expect(listPermissions.PROJECT_ACCESS_INCLUDE.project.select.lists.where).toEqual({
      isVirtual: { not: true },
    })
  })
})

describe('membership of a saved filter grants no task (ADEV-697, rule 5)', () => {
  it('only ever narrows the tasks the viewer was already given', () => {
    // The viewer's tasks are the ONLY input: the filter cannot produce one it was not handed.
    const visibleToViewer = [
      { id: 't1', title: 'mine', priority: 1, completed: false, lists: [{ id: 'l1' }] },
      { id: 't2', title: 'also mine', priority: 3, completed: false, lists: [{ id: 'l1' }] },
    ]
    const savedFilter = { id: 'vl-1', isVirtual: true, filterPriority: '3' }

    const shown = applyVirtualListFilter(visibleToViewer as never, savedFilter as never, 'person-1')

    const givenIds = new Set(visibleToViewer.map(task => task.id))
    expect(shown.every((task: { id: string }) => givenIds.has(task.id))).toBe(true)
    expect(shown.length).toBeLessThanOrEqual(visibleToViewer.length)
  })
})
