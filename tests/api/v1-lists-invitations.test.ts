import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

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

import { GET, DELETE, PUT } from '@/app/api/v1/lists/[id]/invitations/route'
import { authenticateAPI } from '@/lib/api-auth-middleware'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

const mockAuth = vi.mocked(authenticateAPI)
beforeEach(() => prisma8.reset())

const authedUser = {
  userId: 'owner-123',
  source: 'oauth' as const,
  scopes: ['lists:read', 'lists:write'],
  isAIAgent: false,
  user: { id: 'owner-123', email: 'jon@example.com', name: 'Jon', isAIAgent: false },
}

function makeReq(method: 'GET' | 'DELETE' | 'PUT', body?: unknown): NextRequest {
  return new NextRequest('http://localhost/api/v1/lists/list-1/invitations', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
}

const params = Promise.resolve({ id: 'list-1' })

const ownedList = {
  id: 'list-1',
  ownerId: 'owner-123',
  owner: { id: 'owner-123' },
  listMembers: [],
}

const foreignList = {
  id: 'list-1',
  ownerId: 'someone-else',
  owner: { id: 'someone-else' },
  listMembers: [],
}

describe('GET /api/v1/lists/:id/invitations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAuth.mockResolvedValue(authedUser as any)
    prisma8.answer('ListMember.all', [])
  })

  it('returns 404 when list does not exist', async () => {
    prisma8.answer('TaskList.first', null)
    const res = await GET(makeReq('GET'), { params } as any)
    expect(res.status).toBe(404)
  })

  it('returns 403 when caller is neither owner nor admin', async () => {
    prisma8.answer('TaskList.first', foreignList)
    const res = await GET(makeReq('GET'), { params } as any)
    expect(res.status).toBe(403)
  })

  it('returns invitations to list owners', async () => {
    prisma8.answer('TaskList.first', ownedList)
    prisma8.answer('ListInvite.all', [
      {
        id: 'invite-1',
        email: 'guest@example.com',
        role: 'member',
        createdAt: new Date('2026-04-01T10:00:00Z'),
        creator: { id: 'owner-123', name: 'Jon', email: 'jon@example.com' },
      },
    ])

    const res = await GET(makeReq('GET'), { params } as any)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.invitations).toHaveLength(1)
    expect(json.invitations[0]).toMatchObject({
      id: 'invite-1',
      email: 'guest@example.com',
      role: 'member',
      createdBy: { id: 'owner-123', email: 'jon@example.com' },
    })
  })

  it('excludes invitations whose email already joined the list', async () => {
    prisma8.answer('TaskList.first', ownedList)
    prisma8.answer('ListMember.all', [{ user: { email: 'joined@example.com' } }])
    prisma8.answer('ListInvite.all', [])

    await GET(makeReq('GET'), { params } as any)

    expect(prisma8.calls('ListInvite.all')[0].where)
      .toEqual([{ listId: 'list-1' }, { email: { notIn: ['joined@example.com'] } }])
  })
})

describe('DELETE /api/v1/lists/:id/invitations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAuth.mockResolvedValue(authedUser as any)
  })

  it('returns 400 when email is missing', async () => {
    const res = await DELETE(makeReq('DELETE', {}), { params } as any)
    expect(res.status).toBe(400)
  })

  it('returns 404 when list does not exist', async () => {
    prisma8.answer('TaskList.first', null)
    const res = await DELETE(
      makeReq('DELETE', { email: 'guest@example.com' }),
      { params } as any
    )
    expect(res.status).toBe(404)
  })

  it('returns 403 when caller is not owner/admin', async () => {
    prisma8.answer('TaskList.first', foreignList)
    const res = await DELETE(
      makeReq('DELETE', { email: 'guest@example.com' }),
      { params } as any
    )
    expect(res.status).toBe(403)
  })

  it('returns 404 when invitation does not exist', async () => {
    prisma8.answer('TaskList.first', ownedList)
    prisma8.answer('ListInvite.deleteAndCount', 0)

    const res = await DELETE(
      makeReq('DELETE', { email: 'noone@example.com' }),
      { params } as any
    )
    expect(res.status).toBe(404)
  })

  it('cancels invitation when caller is the owner (lowercases email)', async () => {
    prisma8.answer('TaskList.first', ownedList)
    prisma8.answer('ListInvite.deleteAndCount', 1)

    const res = await DELETE(
      makeReq('DELETE', { email: 'GUEST@example.com' }),
      { params } as any
    )
    expect(res.status).toBe(200)
    expect(prisma8.calls('ListInvite.deleteAndCount')[0].where)
      .toEqual([{ listId: 'list-1', email: 'guest@example.com' }])
  })
})

/**
 * Task dc143ab2 — the last /api/lists call site with no v1 successor.
 *
 * Legacy `PATCH /api/lists/:id/members` with `{ email, role, isInvitation }`
 * changes a PENDING invitation's role. v1 split invitations onto their own
 * resource but shipped GET + DELETE only, so that one capability had nowhere
 * to go. It is not vestigial: list-members-manager wires it to a live control
 * with an optimistic update and a rollback, so dropping it would be a
 * user-visible regression.
 */
describe('PUT /api/v1/lists/:id/invitations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAuth.mockResolvedValue(authedUser as any)
  })

  it('updates a pending invitation role when caller is the owner', async () => {
    prisma8.answer('TaskList.first', ownedList)
    prisma8.answer('ListInvite.updateAndCount', 1)

    const res = await PUT(
      makeReq('PUT', { email: 'guest@example.com', role: 'admin' }),
      { params } as any
    )
    expect(res.status).toBe(200)
    expect(prisma8.calls('ListInvite.updateAndCount')[0]).toMatchObject({
      where: [{ listId: 'list-1', email: 'guest@example.com' }],
      args: [{ role: 'admin' }],
    })
  })

  it('lowercases the email, matching DELETE on this route', async () => {
    // Legacy matched the raw string here while its sibling DELETE lowercased,
    // so a role change on a mixed-case invite could miss the row entirely.
    prisma8.answer('TaskList.first', ownedList)
    prisma8.answer('ListInvite.updateAndCount', 1)

    await PUT(makeReq('PUT', { email: 'GUEST@Example.com', role: 'member' }), { params } as any)
    expect(prisma8.calls('ListInvite.updateAndCount')[0].where).toMatchObject([{ email: 'guest@example.com' }])
  })

  it('rejects a role outside admin/member', async () => {
    prisma8.answer('TaskList.first', ownedList)
    const res = await PUT(
      makeReq('PUT', { email: 'guest@example.com', role: 'owner' }),
      { params } as any
    )
    expect(res.status).toBe(400)
    expect(prisma8.calls('ListInvite.updateAndCount')).toEqual([])
  })

  it('requires an email', async () => {
    prisma8.answer('TaskList.first', ownedList)
    const res = await PUT(makeReq('PUT', { role: 'admin' }), { params } as any)
    expect(res.status).toBe(400)
  })

  it('returns 404 when the list does not exist', async () => {
    prisma8.answer('TaskList.first', null)
    const res = await PUT(
      makeReq('PUT', { email: 'guest@example.com', role: 'admin' }),
      { params } as any
    )
    expect(res.status).toBe(404)
  })

  it('returns 403 for a non-admin caller', async () => {
    prisma8.answer('TaskList.first', foreignList)
    const res = await PUT(
      makeReq('PUT', { email: 'guest@example.com', role: 'admin' }),
      { params } as any
    )
    expect(res.status).toBe(403)
    expect(prisma8.calls('ListInvite.updateAndCount')).toEqual([])
  })

  it('returns 404 when no pending invitation matches', async () => {
    prisma8.answer('TaskList.first', ownedList)
    prisma8.answer('ListInvite.updateAndCount', 0)

    const res = await PUT(
      makeReq('PUT', { email: 'noone@example.com', role: 'admin' }),
      { params } as any
    )
    expect(res.status).toBe(404)
  })
})
