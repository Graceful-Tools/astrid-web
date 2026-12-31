import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { PUT } from '@/app/api/v1/lists/[id]/route'
import { authenticateAPI } from '@/lib/api-auth-middleware'
import { prisma } from '@/lib/prisma'

/**
 * ADEV-697 (web half of ADEV-694) — a list's default view on PUT /api/v1/lists/:id.
 *
 * An owner or admin copies their view to the list's own columns with `defaultView`; anyone returns
 * to the default with `resetView`. Neither may bring back what task aa4e7eb0 removed: a member's
 * own sort and filters stay in their own row, and a non-admin cannot write the default.
 */

vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {
    constructor(msg = 'Unauthorized') { super(msg); this.name = 'UnauthorizedError' }
  }
  class ForbiddenError extends Error {
    constructor(msg = 'Forbidden') { super(msg); this.name = 'ForbiddenError' }
  }
  return {
    authenticateAPI: vi.fn(), requireScopes: vi.fn(),
    UnauthorizedError, ForbiddenError, getDeprecationWarning: vi.fn(() => null),
  }
})

vi.mock('@/lib/prisma', () => ({
  prisma: {
    taskList: { update: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn() },
    userListViewPreference: {
      upsert: vi.fn(),
      deleteMany: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(async () => []),
    },
    listMember: { deleteMany: vi.fn(), create: vi.fn() },
    task: { findMany: vi.fn(), updateMany: vi.fn() },
    user: { findUnique: vi.fn(), findMany: vi.fn(async () => []) },
    $transaction: vi.fn(),
  },
}))

const OWNER = { id: 'owner-1', email: 'owner@example.com', name: 'Owner' }
const ADMIN = { id: 'admin-1', email: 'admin@example.com', name: 'Admin' }
const MEMBER = { id: 'member-1', email: 'member@example.com', name: 'Member' }

const list = {
  id: 'list-123',
  name: 'Test List',
  ownerId: OWNER.id,
  listType: 'regular',
  privacy: 'PRIVATE',
  admins: [],
  members: [],
  listMembers: [
    { userId: ADMIN.id, role: 'admin' },
    { userId: MEMBER.id, role: 'member' },
  ],
}

function actAs(user: typeof OWNER) {
  vi.mocked(authenticateAPI).mockResolvedValue({
    userId: user.id,
    source: 'session',
    scopes: ['*'],
    isAIAgent: false,
    user: { ...user, isAIAgent: false },
  })
}

function put(body: unknown) {
  return PUT(
    new NextRequest('http://localhost/api/v1/lists/list-123', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: 'list-123' }) },
  )
}

const prefs = () => vi.mocked(prisma, true).userListViewPreference
const updateData = () => (vi.mocked(prisma.taskList.update) as any).mock.calls[0][0].data

const VIEW = {
  sortBy: 'dueDate',
  filterPriority: '3',
  filterAssignee: 'current_user',
  filterDueDate: 'this_week',
  filterCompletion: 'default',
  filterRepeating: 'all',
  filterAssignedBy: 'all',
  filterInLists: 'dont_filter',
}

describe('PUT /api/v1/lists/[id] — the list default view (ADEV-697)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    actAs(OWNER)
    ;(prisma.$transaction as any).mockImplementation((operation: any) => operation(prisma))
    vi.mocked(prisma.taskList.findFirst).mockResolvedValue(list as any)
    vi.mocked(prisma.taskList.update).mockResolvedValue({
      ...list, owner: OWNER, _count: { tasks: 0 },
    } as any)
    prefs().findUnique.mockResolvedValue(null as never)
    prefs().deleteMany.mockResolvedValue({ count: 1 } as never)
  })

  it('an owner writes the default to the list columns and ends their own view', async () => {
    const res = await put({ defaultView: VIEW })

    expect(res.status).toBe(200)
    expect(updateData()).toMatchObject(VIEW)
    expect(prefs().deleteMany).toHaveBeenCalledWith({ where: { userId: OWNER.id, listId: 'list-123' } })
    // The view they copied is not also written to their row.
    expect(prefs().upsert).not.toHaveBeenCalled()
  })

  it('an admin may set it too', async () => {
    actAs(ADMIN)
    const res = await put({ defaultView: VIEW })

    expect(res.status).toBe(200)
    expect(updateData()).toMatchObject(VIEW)
  })

  it('a member cannot: 403, and nothing is written', async () => {
    actAs(MEMBER)
    const res = await put({ defaultView: VIEW })

    expect(res.status).toBe(403)
    expect(prisma.taskList.update).not.toHaveBeenCalled()
    expect(prefs().upsert).not.toHaveBeenCalled()
    expect(prefs().deleteMany).not.toHaveBeenCalled()
  })

  it('a null in defaultView clears that column, an absent key leaves it', async () => {
    await put({ defaultView: { sortBy: null } })

    expect(updateData()).toEqual({ sortBy: null })
  })

  it('keeps the default to the eight columns a list has', async () => {
    await put({ defaultView: { ...VIEW, filterHiddenStatuses: 'a,b', filterProjectField: 'x:y', name: 'nope' } })

    const data = updateData()
    expect(data).not.toHaveProperty('filterHiddenStatuses')
    expect(data).not.toHaveProperty('filterProjectField')
    expect(data).not.toHaveProperty('name')
  })

  it('refuses a defaultView that is not an object', async () => {
    const res = await put({ defaultView: 'dueDate' })

    expect(res.status).toBe(400)
    expect(prisma.taskList.update).not.toHaveBeenCalled()
  })

  it('a member returns to the default by having their row deleted', async () => {
    actAs(MEMBER)
    const res = await put({ resetView: true })

    expect(res.status).toBe(200)
    expect(prefs().deleteMany).toHaveBeenCalledWith({ where: { userId: MEMBER.id, listId: 'list-123' } })
    expect(prisma.taskList.update).toHaveBeenCalledTimes(1)
    expect(updateData()).toEqual({})
    expect(prefs().upsert).not.toHaveBeenCalled()
  })

  it("a member's ordinary sort change still writes only their own row", async () => {
    actAs(MEMBER)
    const res = await put({ sortBy: 'priority' })

    expect(res.status).toBe(200)
    expect(prefs().upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId_listId: { userId: MEMBER.id, listId: 'list-123' } } }),
    )
    expect(updateData()).not.toHaveProperty('sortBy')
    expect(prefs().deleteMany).not.toHaveBeenCalled()
  })

  it('a rename that repeats the default back does not end following it', async () => {
    // An admin: a member may not rename the list at all, and gets 404.
    actAs(ADMIN)
    const res = await put({ name: 'Renamed', sortBy: (list as any).sortBy ?? null })

    expect(res.status).toBe(200)
    expect(prefs().upsert).not.toHaveBeenCalled()
  })

  it('says whether the caller follows the default', async () => {
    actAs(MEMBER)
    const following = await (await put({ resetView: true })).json()
    expect(following.list.followsDefaultView).toBe(true)

    prefs().findUnique.mockResolvedValue({ userId: MEMBER.id, listId: 'list-123', sortBy: 'priority' } as never)
    const own = await (await put({ sortBy: 'priority' })).json()
    expect(own.list.followsDefaultView).toBe(false)
    expect(own.list.sortBy).toBe('priority')
  })
})
