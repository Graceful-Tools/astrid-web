/** ADEV-884: with `public_lists` off, every public surface answers empty or not found. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const enabled = vi.hoisted(() => vi.fn())
vi.mock('@/lib/feature-flags', () => ({ arePublicListsEnabled: enabled }))
vi.mock('@/lib/public-list-org-access', () => ({
  getUserInstallationIds: vi.fn(async () => []),
  getVisiblePublicWhere: vi.fn(async () => ({ privacy: 'PUBLIC' })),
}))
vi.mock('@/lib/session-utils', () => ({ getUnifiedSession: vi.fn(async () => ({ user: { id: 'u1' } })) }))
vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {}
  class ForbiddenError extends Error {}
  return {
    authenticateAPI: vi.fn(async () => ({
      userId: 'u1', source: 'session', scopes: ['*'], isAIAgent: false,
      user: { id: 'u1', email: 'u@example.com', name: null, isAIAgent: false },
    })),
    requireScopes: vi.fn(),
    getDeprecationWarning: vi.fn(() => null),
    UnauthorizedError,
    ForbiddenError,
  }
})
const popular = vi.hoisted(() => vi.fn(async () => [{ id: 'l1' }]))
vi.mock('@/lib/copy-utils', () => ({
  getPopularPublicLists: popular, getRecentPublicLists: popular, searchPublicLists: popular,
  copyListWithTasks: vi.fn(async () => ({ success: true, copiedList: { id: 'c' }, copiedTasksCount: 0 })),
}))
vi.mock('@/lib/redis', () => ({ RedisCache: { getOrSet: vi.fn(async (_k: string, f: () => unknown) => f()) } }))
const prismaMock = vi.hoisted(() => ({
  taskList: { findMany: vi.fn(async () => []), findUnique: vi.fn(), findFirst: vi.fn(async () => null) },
  task: { findMany: vi.fn(async () => []) },
  user: { findUnique: vi.fn(async () => ({ name: 'U', email: 'u@example.com' })) },
}))
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/task-count-utils', () => ({ getTaskCountInclude: () => ({}), getMultipleListTaskCounts: async () => ({}) }))
vi.mock('@/app/api/mcp/operations/handlers/shared', () => ({
  resolveMCPActor: vi.fn(async () => ({ userId: 'u1', user: {} })),
}))

import { GET as legacyGET } from '@/app/api/lists/public/route'
import { GET as v1Lists } from '@/app/api/v1/public/lists/route'
import { GET as v1Tasks } from '@/app/api/v1/public/tasks/route'
import { POST as copyPOST } from '@/app/api/v1/lists/[id]/copy/route'
import { getPublicLists } from '@/app/api/mcp/operations/handlers/list-operations'

const ctx = { params: Promise.resolve({ id: 'l1' }) } as never
const call = (url: string) => new NextRequest(url) as never
const copyRequest = () =>
  new NextRequest('http://localhost/api/v1/lists/l1/copy', { method: 'POST', body: '{}' }) as never

beforeEach(() => vi.clearAllMocks())

// "Missing" is the flag helper's own answer (tests/lib/public-lists-flag-adev-884.test.ts), so the
// endpoints only ever see on or off.
describe('ADEV-884 public_lists on', () => {
  beforeEach(() => enabled.mockResolvedValue(true))

  it('legacy feed returns lists', async () => {
    const body = await (await legacyGET(new NextRequest('http://localhost/api/lists/public'))).json()
    expect(body.count).toBe(1)
  })
  it('v1 tasks feed queries', async () => {
    await v1Tasks(call('http://localhost/api/v1/public/tasks'), {} as never)
    expect(prismaMock.task.findMany).toHaveBeenCalled()
  })
  it('v1 lists feed queries', async () => {
    await v1Lists(call('http://localhost/api/v1/public/lists'), {} as never)
    expect(prismaMock.taskList.findMany).toHaveBeenCalled()
  })
  it('MCP get_public_lists returns lists', async () => {
    expect((await getPublicLists('tok', 10, 'popular', 'u1')).count).toBe(1)
  })
  it('a non-member copies a public list', async () => {
    prismaMock.taskList.findUnique.mockResolvedValue({ id: 'l1', privacy: 'PUBLIC', ownerId: 'other', listMembers: [], owner: {} })
    expect((await copyPOST(copyRequest(), ctx)).status).toBe(200)
  })
})

describe('ADEV-884 public_lists off: opening a public list by id', () => {
  it('a non-member query drops the public clause, so it is a 404', async () => {
    const { GET } = await import('@/app/api/v1/lists/[id]/route')
    for (const [on, expectPublic] of [[true, true], [false, false]] as const) {
      enabled.mockResolvedValue(on)
      prismaMock.taskList.findFirst.mockClear()
      const res = await GET(call('http://localhost/api/v1/lists/l1'), ctx)
      expect(res.status).toBe(404)
      const where = JSON.stringify((prismaMock.taskList.findFirst.mock.calls as unknown as Array<[{ where: unknown }]>)[0][0].where)
      expect(where.includes('"privacy":"PUBLIC"')).toBe(expectPublic)
    }
  })
})

describe('ADEV-884 public_lists off', () => {
  beforeEach(() => enabled.mockResolvedValue(false))

  it('legacy /api/lists/public is empty', async () => {
    const body = await (await legacyGET(new NextRequest('http://localhost/api/lists/public'))).json()
    expect(body).toEqual({ success: true, lists: [], count: 0 })
    expect(popular).not.toHaveBeenCalled()
  })
  it('v1 public lists is empty', async () => {
    const res = await v1Lists(call('http://localhost/api/v1/public/lists'), {} as never)
    expect((await res.json()).lists).toEqual([])
    expect(prismaMock.taskList.findMany).not.toHaveBeenCalled()
  })
  it('v1 public tasks is empty', async () => {
    const res = await v1Tasks(call('http://localhost/api/v1/public/tasks'), {} as never)
    expect((await res.json()).tasks).toEqual([])
    expect(prismaMock.task.findMany).not.toHaveBeenCalled()
  })
  it('MCP get_public_lists is empty', async () => {
    expect(await getPublicLists('tok', 10, 'popular', 'u1')).toEqual({ success: true, lists: [], count: 0 })
  })
  it('copy of a public list by a non-member is refused', async () => {
    prismaMock.taskList.findUnique.mockResolvedValue({ id: 'l1', privacy: 'PUBLIC', ownerId: 'other', listMembers: [], owner: {} })
    expect((await copyPOST(copyRequest(), ctx)).status).toBe(404)
  })
  it('copy of a public list by its owner still works', async () => {
    prismaMock.taskList.findUnique.mockResolvedValue({ id: 'l1', privacy: 'PUBLIC', ownerId: 'u1', listMembers: [], owner: {} })
    expect((await copyPOST(copyRequest(), ctx)).status).toBe(200)
  })
})
