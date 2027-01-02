import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/v1/lists/[id]/leave/route'
import { authenticateAPI, UnauthorizedError } from '@/lib/api-auth-middleware'
import { answerMemberWrites } from '@/tests/helpers/fake-list-writes'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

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

const MEMBER = { id: 'user-2', email: 'member@example.com', name: 'Member User' }
const OWNER = { id: 'user-1', email: 'owner@example.com', name: 'Owner User' }

// v1 authenticates through authenticateAPI; null means no credential.
function signIn(user: typeof MEMBER | null) {
  if (!user) {
    vi.mocked(authenticateAPI).mockRejectedValue(new UnauthorizedError())
    return
  }
  vi.mocked(authenticateAPI).mockResolvedValue({
    userId: user.id,
    source: 'session',
    scopes: ['*'],
    isAIAgent: false,
    user: { ...user, isAIAgent: false },
  })
}

const mockList = { id: 'list-1', name: 'Test List', ownerId: OWNER.id, isVirtual: false, listMembers: [] }

async function leave() {
  const request = new NextRequest('http://localhost/api/v1/lists/list-1/leave', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  })
  const response = await POST(request, { params: Promise.resolve({ id: 'list-1' }) })
  return { status: response.status, data: await response.json() }
}

const LEFT = { status: 200, data: expect.objectContaining({ message: 'Successfully left the list' }) }
const LAST_ADMIN = {
  status: 400,
  data: expect.objectContaining({
    error: 'Cannot leave as the last admin. Either promote another member to admin or delete the list.',
    isLastAdmin: true,
  }),
}

beforeEach(() => {
  vi.clearAllMocks()
  signIn(MEMBER)
})

describe('POST /api/v1/lists/[id]/leave', () => {
  it('allows regular member to leave list', async () => {
    answerMemberWrites(mockList, { seat: { role: 'member' } })

    expect(await leave()).toEqual(LEFT)
    expect(prisma8.calls('ListMember.deleteAndCount')).toMatchObject([{ where: [{ listId: 'list-1', userId: 'user-2' }] }])
    expect(prisma8.calls('ListInvite.deleteAndCount')).toMatchObject([
      { where: [{ listId: 'list-1', email: 'member@example.com' }] },
    ])
  })

  it('allows admin to leave if there are other admins', async () => {
    answerMemberWrites(mockList, { seat: { role: 'admin' }, admins: 2 })

    expect(await leave()).toEqual(LEFT)
  })

  it('prevents last admin from leaving', async () => {
    // Both the owner AND the only admin: one admin seat, and the owner is already in that count.
    signIn(OWNER)
    answerMemberWrites(mockList, { seat: { role: 'admin' }, ownerSeat: { id: 'member-1' }, admins: 1 })

    expect(await leave()).toEqual(LAST_ADMIN)
    expect(prisma8.calls('ListMember.deleteAndCount')).toEqual([])
  })

  it('allows owner to leave if there are other admins', async () => {
    signIn(OWNER)
    answerMemberWrites(mockList, { seat: { role: 'admin' }, ownerSeat: { id: 'member-1' }, admins: 2 })

    expect(await leave()).toEqual(LEFT)
  })

  it('prevents owner from leaving if they are the only admin, even on a plain seat', async () => {
    signIn(OWNER)
    answerMemberWrites(mockList, { seat: { role: 'member' }, admins: 0 })

    expect(await leave()).toEqual(LAST_ADMIN)
  })

  it('returns 404 if user is not a member', async () => {
    answerMemberWrites(mockList)

    expect(await leave()).toMatchObject({ status: 404, data: { error: 'You are not a member of this list' } })
  })

  it('returns 404 if list does not exist', async () => {
    answerMemberWrites(null)

    expect(await leave()).toMatchObject({ status: 404, data: { error: 'List not found' } })
  })

  it('returns 404 if user left but no member record existed', async () => {
    answerMemberWrites(mockList, { seat: { role: 'member' } })
    prisma8.answer('ListMember.deleteAndCount', 0)

    expect(await leave()).toMatchObject({ status: 404, data: { error: 'You are not a member of this list' } })
  })

  it('returns 401 for unauthenticated users', async () => {
    signIn(null)

    expect((await leave()).status).toBe(401)
  })

  it('handles admin count calculation with owner not in members table', async () => {
    // One admin seat and an owner who holds none: two admins, so this one may leave.
    answerMemberWrites(mockList, { seat: { role: 'admin' }, admins: 1 })

    expect(await leave()).toEqual(LEFT)
  })
})
