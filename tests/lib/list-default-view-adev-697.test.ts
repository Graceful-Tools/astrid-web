import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * ADEV-697 (web half of ADEV-694) — the pieces under a list's default view: the overlay that says
 * whether someone follows it, the reset, the client bodies, and the core's permission answer.
 */

vi.mock('@/lib/prisma', () => ({
  prisma: {
    userListViewPreference: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      upsert: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}))

import {
  hydrateListViewPreferences,
  hydrateSingleListViewPreferences,
  parseListDefaultView,
  resetListViewPreferences,
} from '@/lib/list-view-preferences'
import {
  LIST_DEFAULT_VIEW_FIELDS,
  followsListDefaultView,
  returnToDefaultViewBody,
  setDefaultViewBody,
} from '@/lib/list-default-view'
import { canUserSetListDefaultView } from '@/lib/list-permissions'
import { prisma } from '@/lib/prisma'

const mockPrisma = vi.mocked(prisma, true)

/** A list row as the overlay sees it; `followsDefaultView` is what the overlay sets. */
type ListRow = { id: string; sortBy?: string | null; followsDefaultView?: boolean }

beforeEach(() => {
  vi.clearAllMocks()
  mockPrisma.userListViewPreference.findMany.mockResolvedValue([] as never)
  mockPrisma.userListViewPreference.findUnique.mockResolvedValue(null as never)
  mockPrisma.userListViewPreference.deleteMany.mockResolvedValue({ count: 0 } as never)
})

describe('followsDefaultView (ADEV-697)', () => {
  it('is true for someone with no row, and their view is the list columns', async () => {
    const [list] = await hydrateListViewPreferences([{ id: 'l1', sortBy: 'dueDate' } as ListRow], 'u1')
    expect(list.followsDefaultView).toBe(true)
    expect(list.sortBy).toBe('dueDate')
  })

  it('is false for someone with a row, and the row wins', async () => {
    mockPrisma.userListViewPreference.findMany.mockResolvedValue([
      { userId: 'u1', listId: 'l1', sortBy: 'priority' },
    ] as never)
    const [list] = await hydrateListViewPreferences([{ id: 'l1', sortBy: 'dueDate' } as ListRow], 'u1')
    expect(list.followsDefaultView).toBe(false)
    expect(list.sortBy).toBe('priority')
  })

  it('is set on the single-list read too', async () => {
    const list = await hydrateSingleListViewPreferences({ id: 'l1' } as ListRow, 'u1')
    expect(list.followsDefaultView).toBe(true)
  })

  it('one person following does not make another follow', async () => {
    mockPrisma.userListViewPreference.findMany.mockResolvedValue([
      { userId: 'u2', listId: 'l1', sortBy: 'priority' },
    ] as never)
    const [list] = await hydrateListViewPreferences([{ id: 'l1', sortBy: 'dueDate' } as ListRow], 'u2')
    expect(list.followsDefaultView).toBe(false)
  })
})

describe('resetListViewPreferences (ADEV-697)', () => {
  it('deletes only the caller’s own row for that list', async () => {
    await resetListViewPreferences({ userId: 'u1', listId: 'l1' })
    expect(mockPrisma.userListViewPreference.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u1', listId: 'l1' },
    })
  })
})

describe('parseListDefaultView (ADEV-697)', () => {
  it('keeps the list columns, normalises to strings and nulls, and drops the rest', () => {
    expect(
      parseListDefaultView({ sortBy: 'title', filterPriority: 3, filterInLists: null, filterHiddenStatuses: 'x', other: 1 }),
    ).toEqual({ sortBy: 'title', filterPriority: '3', filterInLists: null })
  })

  it('is null for anything that is not an object', () => {
    for (const value of ['x', 3, null, [], undefined]) expect(parseListDefaultView(value)).toBeNull()
  })
})

describe('client bodies (ADEV-697)', () => {
  it('sets the default from the current view, whole, with null for none', () => {
    const { defaultView } = setDefaultViewBody({ sortBy: 'dueDate', filterPriority: '2' })
    expect(Object.keys(defaultView).sort()).toEqual([...LIST_DEFAULT_VIEW_FIELDS].sort())
    expect(defaultView).toMatchObject({ sortBy: 'dueDate', filterPriority: '2', filterAssignee: null })
  })

  it('returns to the default with resetView', () => {
    expect(returnToDefaultViewBody()).toEqual({ resetView: true })
  })

  it('reads a list that did not say as having their own view', () => {
    expect(followsListDefaultView({})).toBe(false)
    expect(followsListDefaultView({ followsDefaultView: true })).toBe(true)
  })
})

describe('who may set the default (core, ADEV-694)', () => {
  const list = { ownerId: 'owner', listMembers: [{ userId: 'a', role: 'admin' }, { userId: 'm', role: 'member' }] }

  it('owner and admin may; a member may not', () => {
    expect(canUserSetListDefaultView({ id: 'owner' }, list as never)).toBe(true)
    expect(canUserSetListDefaultView({ id: 'a' }, list as never)).toBe(true)
    expect(canUserSetListDefaultView({ id: 'm' }, list as never)).toBe(false)
    expect(canUserSetListDefaultView({ id: 'stranger' }, list as never)).toBe(false)
  })
})
