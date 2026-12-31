import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    taskList: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    project: { findUnique: vi.fn() },
    gitHubInstallationAccess: { findMany: vi.fn().mockResolvedValue([]) },
    secureFile: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    listMember: {
      findFirst: vi.fn(),
    },
    userListViewPreference: {
      upsert: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
    },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
}))

vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {
    constructor(msg = 'Unauthorized') { super(msg); this.name = 'UnauthorizedError' }
  }
  class ForbiddenError extends Error {
    constructor(msg = 'Forbidden') { super(msg); this.name = 'ForbiddenError' }
  }
  return {
    authenticateAPI: vi.fn(),
    requireScopes: vi.fn(),
    UnauthorizedError,
    ForbiddenError,
    getDeprecationWarning: vi.fn(() => null),
  }
})

vi.mock('@/lib/favorites', () => ({
  hydrateSingleListFavorite: vi.fn(async (list: any) => {
    list.isFavorite = false
    list.favoriteOrder = null
  }),
  toggleFavorite: vi.fn(),
}))

vi.mock('@/lib/analytics-events', () => ({
  AnalyticsEventType: { LIST_EDITED: 'LIST_EDITED', LIST_DELETED: 'LIST_DELETED' },
  trackEventFromRequest: vi.fn(),
}))

import { GET, PUT, DELETE } from '@/app/api/v1/lists/[id]/route'
import { prisma } from '@/lib/prisma'
import { authenticateAPI } from '@/lib/api-auth-middleware'
import { toggleFavorite } from '@/lib/favorites'

const mockPrisma = vi.mocked(prisma, true)
const mockAuth = vi.mocked(authenticateAPI)
const mockToggleFavorite = vi.mocked(toggleFavorite)

const ownerAuth = {
  userId: 'owner-1',
  source: 'oauth' as const,
  scopes: ['lists:read', 'lists:write'],
  isAIAgent: false,
  user: { id: 'owner-1', email: 'jon@example.com', name: 'Jon', isAIAgent: false },
}

const memberAuth = {
  ...ownerAuth,
  userId: 'member-1',
  user: { ...ownerAuth.user, id: 'member-1' },
}

function makeReq(method: 'GET' | 'PUT' | 'DELETE', body?: unknown): NextRequest {
  return new NextRequest('http://localhost/api/v1/lists/list-1', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
}

const params = Promise.resolve({ id: 'list-1' })

const baseList = {
  id: 'list-1',
  name: 'My List',
  description: '',
  color: '#3b82f6',
  imageUrl: null,
  privacy: 'PRIVATE',
  ownerId: 'owner-1',
  isVirtual: false,
  virtualListType: null,
  sortBy: null,
  manualSortOrder: null,
  filterPriority: null,
  filterAssignee: null,
  filterDueDate: null,
  filterCompletion: null,
  filterRepeating: null,
  filterAssignedBy: null,
  filterInLists: null,
  defaultPriority: null,
  defaultRepeating: null,
  defaultAssigneeId: null,
  defaultIsPrivate: null,
  defaultDueDate: null,
  defaultDueTime: null,
  githubRepositoryId: null,
  preferredAiProvider: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  owner: { id: 'owner-1', name: 'Jon', email: 'jon@example.com', image: null },
  listMembers: [],
  listInvites: [],
  _count: { tasks: 5 },
}

/** Somebody else's list, where `member-1` has an ordinary seat. */
const memberList = { ...baseList, ownerId: 'someone-else', listMembers: [{ userId: 'member-1', role: 'member' }] }

describe('GET /api/v1/lists/:id', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAuth.mockResolvedValue(ownerAuth as any)
    ;(mockPrisma.secureFile.updateMany as any).mockResolvedValue({ count: 1 })
    ;(mockPrisma.$transaction as any).mockImplementation((operation: any) => operation(mockPrisma))
  })

  it('returns 404 when caller has no access', async () => {
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue(null)
    const res = await GET(makeReq('GET'), { params } as any)
    expect(res.status).toBe(404)
  })

  it('returns the list when caller is owner', async () => {
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue(baseList)
    const res = await GET(makeReq('GET'), { params } as any)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.list.id).toBe('list-1')
    expect(json.list.taskCount).toBe(5)
  })
})

describe('PUT /api/v1/lists/:id', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAuth.mockResolvedValue(ownerAuth as any)
    ;(mockPrisma.taskList.update as any).mockResolvedValue(baseList)
    ;(mockPrisma.secureFile.findUnique as any).mockResolvedValue(null)
    ;(mockPrisma.secureFile.updateMany as any).mockResolvedValue({ count: 1 })
    ;(mockPrisma.$transaction as any).mockImplementation((operation: any) => operation(mockPrisma))
    ;(mockPrisma.listMember.findFirst as any).mockResolvedValue(null)
  })

  it('returns 404 when list not found / no permission', async () => {
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue(null)
    const res = await PUT(makeReq('PUT', { name: 'Renamed' }), { params } as any)
    expect(res.status).toBe(404)
  })

  it('owner can update content fields', async () => {
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue(baseList)
    const res = await PUT(makeReq('PUT', { name: 'Renamed', description: 'New' }), { params } as any)
    expect(res.status).toBe(200)
    const updateCall = (mockPrisma.taskList.update as any).mock.calls[0][0]
    expect(updateCall.data).toMatchObject({ name: 'Renamed', description: 'New' })
  })

  it('claims a generated image while updating the list', async () => {
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue(baseList)
    ;(mockPrisma.secureFile.findUnique as any).mockResolvedValue({
      id: 'file-1',
      uploadedBy: 'owner-1',
      attachTarget: 'list-image',
      listId: null,
    })

    const res = await PUT(
      makeReq('PUT', { imageUrl: 'https://blob/generated' }),
      { params } as any,
    )

    expect(res.status).toBe(200)
    expect(mockPrisma.secureFile.updateMany).toHaveBeenCalledWith({
      where: { id: 'file-1', OR: [{ listId: null }, { listId: 'list-1' }] },
      data: { listId: 'list-1' },
    })
  })

  // 2026-05-16: "Create Board" from iOS list settings did nothing.
  // iOS attaches a list to a new project via PUT /api/v1/lists/:id
  // with { projectId }, but this handler's allowlist didn't include
  // projectId — it was silently dropped, the list never attached,
  // and the response came back with projectId still null.
  it('owner can attach the list to a project (projectId)', async () => {
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue(baseList)
    // AWTD-1540: the caller must belong to the project; iOS owns the one it just created.
    ;(mockPrisma.project.findUnique as any).mockResolvedValue({ ownerId: 'owner-1', members: [] })
    const res = await PUT(makeReq('PUT', { projectId: 'project-9' }), { params } as any)
    expect(res.status).toBe(200)
    const updateCall = (mockPrisma.taskList.update as any).mock.calls[0][0]
    expect(updateCall.data.projectId).toBe('project-9')
  })

  it('owner can detach the list from a project (projectId: null)', async () => {
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue(baseList)
    const res = await PUT(makeReq('PUT', { projectId: null }), { params } as any)
    expect(res.status).toBe(200)
    const updateCall = (mockPrisma.taskList.update as any).mock.calls[0][0]
    expect(updateCall.data.projectId).toBeNull()
  })

  it('non-admin member cannot attach a list to a project', async () => {
    mockAuth.mockResolvedValue(memberAuth as any)
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue(memberList)

    const res = await PUT(makeReq('PUT', { projectId: 'project-9' }), { params } as any)
    expect(res.status).toBe(404)
    expect(mockPrisma.taskList.update).not.toHaveBeenCalled()
  })

  it('non-admin member cannot update content fields, but their own sort goes through', async () => {
    mockAuth.mockResolvedValue(memberAuth as any)
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue(memberList)

    // The role used to be part of the query, so this read found nothing. It is now
    // decided from the row (ADEV-1580); the answer is the same 404.
    const sneaky = await PUT(makeReq('PUT', { name: 'sneaky', sortBy: 'priority' }), { params } as any)
    expect(sneaky.status).toBe(404)
    expect(mockPrisma.taskList.update).not.toHaveBeenCalled()
    expect(mockPrisma.userListViewPreference.upsert).not.toHaveBeenCalled()

    const res = await PUT(makeReq('PUT', { sortBy: 'priority' }), { params } as any)
    expect(res.status).toBe(200)
    const updateCall = (mockPrisma.taskList.update as any).mock.calls[0][0]

    // `sortBy` lands on this member's OWN row, not the shared list — same shape
    // as isFavorite below. A member may still change their own view of a list
    // they cannot administer; they just no longer change everyone's
    // (task aa4e7eb0).
    expect(updateCall.data.sortBy).toBeUndefined()
    expect(mockPrisma.userListViewPreference.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId_listId: { userId: 'member-1', listId: 'list-1' } },
        update: { sortBy: 'priority' },
      })
    )
  })

  it('a filter written by one member does not touch the shared list row', async () => {
    // The bug this task fixes, at the route: two people on a shared list were
    // writing the same column, so whoever saved last decided what the other saw.
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue(baseList)

    await PUT(makeReq('PUT', { filterCompletion: 'hide' }), { params } as any)

    const updateCall = (mockPrisma.taskList.update as any).mock.calls[0][0]
    expect(updateCall.data.filterCompletion).toBeUndefined()
    expect(mockPrisma.userListViewPreference.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { filterCompletion: 'hide' } })
    )
  })

  it('isFavorite goes through toggleFavorite, not the TaskList row', async () => {
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue(baseList)
    await PUT(makeReq('PUT', { isFavorite: true }), { params } as any)
    expect(mockToggleFavorite).toHaveBeenCalledWith('owner-1', 'list-1', true)
    const updateCall = (mockPrisma.taskList.update as any).mock.calls[0][0]
    expect(updateCall.data.isFavorite).toBeUndefined()
  })

  it('filter-only update widens the permission query to any member', async () => {
    mockAuth.mockResolvedValue(memberAuth as any)
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue({ ...baseList, ownerId: 'someone-else' })

    await PUT(makeReq('PUT', { sortBy: 'manual' }), { params } as any)

    const findCall = (mockPrisma.taskList.findFirst as any).mock.calls[0][0]
    // filter-only path uses no role restriction in the OR
    expect(findCall.where.OR).toEqual(
      expect.arrayContaining([
        { ownerId: 'member-1' },
        { listMembers: { some: { userId: 'member-1' } } },
      ])
    )
  })
})

// Task dce843a1: TaskList.showSubtasks — the field the iOS/Mac "Per-list
// show/hide subtasks" companion is blocked on. iOS reads it off the list
// payload and writes it back through this handler.
describe('showSubtasks on /api/v1/lists/:id', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAuth.mockResolvedValue(ownerAuth as any)
    ;(mockPrisma.listMember.findFirst as any).mockResolvedValue(null)
  })

  it('GET emits showSubtasks', async () => {
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue({ ...baseList, showSubtasks: false })
    const res = await GET(makeReq('GET'), { params } as any)
    const json = await res.json()
    expect(json.list.showSubtasks).toBe(false)
  })

  it('GET reports a null column as true — absent must mean SHOW', async () => {
    // A row written before the column existed must not read back as "hide",
    // or the list silently empties itself of subtasks.
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue({ ...baseList, showSubtasks: null })
    const res = await GET(makeReq('GET'), { params } as any)
    const json = await res.json()
    expect(json.list.showSubtasks).toBe(true)
  })

  it('owner can set showSubtasks', async () => {
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue(baseList)
    ;(mockPrisma.taskList.update as any).mockResolvedValue({ ...baseList, showSubtasks: false })
    const res = await PUT(makeReq('PUT', { showSubtasks: false }), { params } as any)
    expect(res.status).toBe(200)
    const updateCall = (mockPrisma.taskList.update as any).mock.calls[0][0]
    expect(updateCall.data.showSubtasks).toBe(false)
    expect((await res.json()).list.showSubtasks).toBe(false)
  })

  it('a whole-list PUT that omits showSubtasks leaves the stored value alone', async () => {
    // An older client round-tripping a list object it fetched before the
    // field existed must not reset someone's toggle.
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue({ ...baseList, showSubtasks: false })
    ;(mockPrisma.taskList.update as any).mockResolvedValue({ ...baseList, showSubtasks: false })
    await PUT(makeReq('PUT', { name: 'Renamed', description: 'New' }), { params } as any)
    const updateCall = (mockPrisma.taskList.update as any).mock.calls[0][0]
    expect(updateCall.data).not.toHaveProperty('showSubtasks')
  })

  it('a non-boolean showSubtasks is ignored rather than coerced', async () => {
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue(baseList)
    ;(mockPrisma.taskList.update as any).mockResolvedValue(baseList)
    await PUT(makeReq('PUT', { showSubtasks: 'false' }), { params } as any)
    const updateCall = (mockPrisma.taskList.update as any).mock.calls[0][0]
    expect(updateCall.data).not.toHaveProperty('showSubtasks')
  })

  it('a non-admin member cannot change showSubtasks', async () => {
    mockAuth.mockResolvedValue(memberAuth as any)
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue(memberList)
    const res = await PUT(makeReq('PUT', { showSubtasks: false }), { params } as any)
    expect(res.status).toBe(404)
    expect(mockPrisma.taskList.update).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/v1/lists/:id', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAuth.mockResolvedValue(ownerAuth as any)
    ;(mockPrisma.secureFile.updateMany as any).mockResolvedValue({ count: 1 })
    ;(mockPrisma.$transaction as any).mockImplementation((operation: any) => operation(mockPrisma))
  })

  it('returns 404 when caller is not the owner', async () => {
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue(null)
    const res = await DELETE(makeReq('DELETE'), { params } as any)
    expect(res.status).toBe(404)
    expect(mockPrisma.taskList.delete).not.toHaveBeenCalled()
  })

  it('deletes when caller is the owner', async () => {
    ;(mockPrisma.taskList.findFirst as any).mockResolvedValue(baseList)
    ;(mockPrisma.taskList.delete as any).mockResolvedValue({})
    const res = await DELETE(makeReq('DELETE'), { params } as any)
    expect(res.status).toBe(200)
    expect(mockPrisma.taskList.delete).toHaveBeenCalledWith({ where: { id: 'list-1' } })
  })
})
