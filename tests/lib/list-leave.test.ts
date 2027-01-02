/**
 * Task e0613ae5 — fourth slice of collapsing the duplicated legacy↔v1 routes.
 *
 * `POST /api/lists/:id/leave` and its v1 twin were two independent copies. The
 * rule now lives in lib/list-leave.ts; each route keeps its own auth and
 * response shape.
 *
 * The interesting part of this pair is the last-admin arithmetic, which is not
 * a simple count. An owner who has no `admin` row in ListMember is still an
 * admin, so the total is `adminCount + (owner has no admin row ? 1 : 0)`. Get
 * that wrong in the lenient direction and the last admin walks out of a shared
 * list, leaving members who cannot administer it.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// What follows a leave — caches and the list_member_removed event — is the
// member service's one implementation (spec §5.2 step 6). leaveList used to
// clear only the leaver's own cache and tell nobody.
const { announceListMemberRemoved } = vi.hoisted(() => ({ announceListMemberRemoved: vi.fn() }))
vi.mock('@/services/list-member.service', () => ({ announceListMemberRemoved }))

import { leaveList } from '@/lib/list-leave'
import { answerMemberWrites } from '@/tests/helpers/fake-list-writes'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

const LIST = { id: 'list-1', name: 'Work', ownerId: 'owner-1' }
const OWNER_SEAT = { id: 'm-owner' }

const ended = () => prisma8.calls('ListMember.deleteAndCount')

beforeEach(() => {
  vi.resetAllMocks()
  answerMemberWrites(LIST, { seat: { role: 'member' }, ownerSeat: OWNER_SEAT })
})

describe('leaveList (task e0613ae5)', () => {
  it('404s a list that does not exist', async () => {
    answerMemberWrites(null)

    const result = await leaveList({ listId: 'nope', userId: 'u-1' })

    expect(result).toMatchObject({ ok: false, status: 404 })
    expect(ended()).toEqual([])
  })

  it('404s someone who is not a member', async () => {
    answerMemberWrites(LIST, { ownerSeat: OWNER_SEAT })

    const result = await leaveList({ listId: 'list-1', userId: 'stranger' })

    expect(result).toMatchObject({ ok: false, status: 404 })
    expect(ended()).toEqual([])
  })

  it('lets a plain member leave without any admin arithmetic', async () => {
    const result = await leaveList({ listId: 'list-1', userId: 'u-1', userEmail: 'u@example.com' })

    expect(result).toEqual({ ok: true })
    expect(ended()).toMatchObject([{ where: [{ listId: 'list-1', userId: 'u-1' }], inTransaction: true }])
    expect(prisma8.calls('ListMember.aggregate')).toEqual([])
  })

  it('refuses the LAST admin, and says so', async () => {
    answerMemberWrites(LIST, { seat: { role: 'admin' }, ownerSeat: OWNER_SEAT, admins: 1 })

    const result = await leaveList({ listId: 'list-1', userId: 'owner-1' })

    expect(result).toMatchObject({ ok: false, status: 400, isLastAdmin: true })
    expect(ended()).toEqual([])
  })

  it('lets an admin leave when another admin remains', async () => {
    answerMemberWrites(LIST, { seat: { role: 'admin' }, ownerSeat: OWNER_SEAT, admins: 2 })

    const result = await leaveList({ listId: 'list-1', userId: 'admin-2' })

    expect(result).toEqual({ ok: true })
    expect(prisma8.calls('ListMember.aggregate')).toMatchObject([{ where: [{ listId: 'list-1', role: 'admin' }] }])
  })

  it('counts an owner with NO admin row as an admin', async () => {
    // The arithmetic that is easy to lose. One admin row + an owner who holds
    // no admin row = two admins, so that one admin may leave. Drop the +1 and
    // this user is wrongly told they are the last admin.
    answerMemberWrites(LIST, { seat: { role: 'admin' }, admins: 1 })

    const result = await leaveList({ listId: 'list-1', userId: 'admin-2' })

    expect(result).toEqual({ ok: true })
  })

  it('clears a pending invitation so leaving actually sticks', async () => {
    await leaveList({ listId: 'list-1', userId: 'u-1', userEmail: 'u@example.com' })

    expect(prisma8.calls('ListInvite.deleteAndCount')).toMatchObject([
      { where: [{ listId: 'list-1', email: 'u@example.com' }] },
    ])
  })

  it('still lets a user with no email leave', async () => {
    // Legacy asserted `session.user.email!` here. v1 guarded it, and that is
    // the version kept: no email is not a reason to be stuck in a list.
    const result = await leaveList({ listId: 'list-1', userId: 'u-1', userEmail: null })

    expect(result).toEqual({ ok: true })
    expect(prisma8.calls('ListInvite.deleteAndCount')).toEqual([])
  })

  it('leaves successfully even if cache invalidation blows up', async () => {
    announceListMemberRemoved.mockRejectedValue(new Error('redis down'))

    const result = await leaveList({ listId: 'list-1', userId: 'u-1' })

    // The membership row is already gone; failing the request here would tell
    // the user they are still in a list they have left.
    expect(result).toEqual({ ok: true })
  })

  it('404s if the delete removed nothing (raced with another leave)', async () => {
    prisma8.answer('ListMember.deleteAndCount', 0)

    const result = await leaveList({ listId: 'list-1', userId: 'u-1' })

    expect(result).toMatchObject({ ok: false, status: 404 })
  })
})

describe('leaving is announced (spec §5.2 step 6)', () => {
  it('announces the removal with the roster as it was before the leave', async () => {
    answerMemberWrites(
      { ...LIST, color: '#000', isVirtual: false, listMembers: [{ userId: 'u-1' }, { userId: 'u-2' }] },
      { seat: { role: 'member' }, ownerSeat: OWNER_SEAT },
    )

    await leaveList({ listId: 'list-1', userId: 'u-1' })

    expect(announceListMemberRemoved).toHaveBeenCalledWith({
      list: expect.objectContaining({ id: 'list-1', listMembers: [{ userId: 'u-1' }, { userId: 'u-2' }] }),
      member: { id: 'u-1' },
      actor: { id: 'u-1' },
    })
  })

  it('announces nothing when the leave is refused', async () => {
    answerMemberWrites(LIST, { ownerSeat: OWNER_SEAT })

    await leaveList({ listId: 'list-1', userId: 'u-1' })

    expect(announceListMemberRemoved).not.toHaveBeenCalled()
  })
})
