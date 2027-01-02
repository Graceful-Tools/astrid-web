/**
 * DELETE /api/v1/projects/:id — authorization (AWTD-1341).
 *
 * Only the project's owner may delete it; an admin member or a plain member
 * is refused before anything is touched. When the owner deletes, the domain
 * lists are DETACHED (projectId → null) through lib/projects-service, never
 * deleted with the project.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const authenticateAPI = vi.hoisted(() => vi.fn())
const projectFindUnique = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {
    constructor(msg = 'Unauthorized') { super(msg); this.name = 'UnauthorizedError' }
  }
  class ForbiddenError extends Error {
    constructor(msg = 'Forbidden') { super(msg); this.name = 'ForbiddenError' }
  }
  return {
    authenticateAPI, requireScopes: vi.fn(),
    UnauthorizedError, ForbiddenError, getDeprecationWarning: vi.fn(() => null),
  }
})
vi.mock('@/lib/redis', () => ({
  RedisCache: { invalidate: { userListsAllVersions: vi.fn().mockResolvedValue(undefined) } },
}))
vi.mock('@/lib/prisma', () => ({ prisma: { project: { findUnique: projectFindUnique } } }))
const detachSpy = vi.hoisted(() => ({ fn: undefined as undefined | ReturnType<typeof vi.fn> }))
vi.mock('@/lib/projects-service', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/projects-service')>()
  detachSpy.fn = vi.fn(actual.deleteProjectAndDetachLists)
  return { ...actual, deleteProjectAndDetachLists: detachSpy.fn }
})

import { DELETE } from '@/app/api/v1/projects/[id]/route'
import { UnauthorizedError } from '@/lib/api-auth-middleware'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

const PROJECT = {
  id: 'project-1',
  ownerId: 'owner-1',
  members: [
    { userId: 'admin-1', role: 'admin' },
    { userId: 'member-1', role: 'member' },
  ],
  lists: [
    { id: 'list-a', listType: 'domain', ownerId: 'owner-1' },
    { id: 'list-b', listType: 'domain', ownerId: 'admin-1' },
    { id: 'status-1', listType: 'status', ownerId: 'owner-1' },
  ],
}

const ctx = { params: Promise.resolve({ id: 'project-1' }) } as never
const del = () => DELETE(new NextRequest('http://localhost/api/v1/projects/project-1', { method: 'DELETE' }), ctx)
const signIn = (id: string | null) =>
  id
    ? authenticateAPI.mockResolvedValue({
        userId: id,
        source: 'session',
        scopes: ['*'],
        isAIAgent: false,
        user: { id, email: `${id}@example.com`, name: null, isAIAgent: false },
      })
    : authenticateAPI.mockRejectedValue(new UnauthorizedError())

function expectUntouched() {
  expect(detachSpy.fn).not.toHaveBeenCalled()
  expect(prisma8.calls('Project.deleteAndCount')).toEqual([])
  expect(prisma8.calls('TaskList.updateAndCount')).toEqual([])
}

beforeEach(() => {
  vi.clearAllMocks()
  projectFindUnique.mockResolvedValue(PROJECT)
  prisma8.reset()
  prisma8.answer('Project.first', PROJECT)
  prisma8.answer('Project.deleteAndCount', 1)
  prisma8.answer('TaskList.updateAndCount', 2)
  prisma8.answer('User.all', [])
})

describe('DELETE /api/v1/projects/:id authorization (AWTD-1341)', () => {
  it('AWTD-1341: refuses a signed-out caller with 401', async () => {
    signIn(null)
    expect((await del()).status).toBe(401)
    expectUntouched()
  })

  it('AWTD-1341: refuses an ADMIN member (not the owner) with 403', async () => {
    signIn('admin-1')
    expect((await del()).status).toBe(403)
    expectUntouched()
  })

  it('AWTD-1341: refuses a plain member with 403', async () => {
    signIn('member-1')
    expect((await del()).status).toBe(403)
    expectUntouched()
  })

  it('AWTD-1341: refuses a stranger with 403', async () => {
    signIn('stranger-1')
    expect((await del()).status).toBe(403)
    expectUntouched()
  })

  it('AWTD-1341: the owner deletes the project and its domain lists are detached, not deleted', async () => {
    signIn('owner-1')
    const res = await del()
    expect(res.status).toBe(200)
    expect(detachSpy.fn).toHaveBeenCalledWith('project-1')
    expect(prisma8.calls('TaskList.updateAndCount')[0])
      .toMatchObject({ where: [{ id: { in: ['list-a', 'list-b'] } }], args: [{ projectId: null }], inTransaction: true })
    // A query the test did not answer fails, so no list was deleted.
    expect(prisma8.calls('Project.deleteAndCount')).toMatchObject([{ where: [{ id: 'project-1' }], inTransaction: true }])
    expect(await res.json()).toEqual({
      success: true,
      detachedListIds: ['list-a', 'list-b'],
      meta: { apiVersion: 'v1', authSource: 'session' },
    })
  })
})
