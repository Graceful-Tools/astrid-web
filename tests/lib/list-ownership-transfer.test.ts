/**
 * Task 359ca48f — `POST /api/v1/lists/:id/transfer-ownership`, the route the
 * Mac/iOS "Transfer Ownership & Leave" control is waiting on.
 *
 * Same shape as lib/list-leave.ts (task e0613ae5): the rule lives here with no
 * route around it, so the v1 door and the legacy one cannot drift. Each route
 * keeps only its own auth and response envelope.
 *
 * The part worth pinning down is that the transfer is ONE transaction. It
 * changes `ownerId` and removes two membership rows, and a partial application
 * of that is a list with an owner who is also a plain member, or worse a list
 * whose old owner has already been removed while ownership never moved — i.e.
 * a list nobody can administer.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/redis', () => ({
  RedisCache: { invalidate: { userListsAllVersions: vi.fn() } },
}))

// The old owner leaves in a transfer; that is announced through the member
// service like any other departure (spec §5.2 step 6). It used to be silent.
const { announceListMemberRemoved } = vi.hoisted(() => ({ announceListMemberRemoved: vi.fn() }))
vi.mock('@/services/list-member.service', () => ({ announceListMemberRemoved }))

import { listEligibleNewOwners, transferListOwnership } from '@/lib/list-ownership-transfer'
import { BRAND } from '@/lib/brand/config'
import { RedisCache } from '@/lib/redis'
import { answerMemberWrites } from '@/tests/helpers/fake-list-writes'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

const mockRedis = vi.mocked(RedisCache, true)

const LIST = { id: 'list-1', ownerId: 'owner-1' }

const handedOver = () => prisma8.calls('TaskList.updateFirst')

beforeEach(() => {
  vi.clearAllMocks()
  // Carries `user` because the real query selects it: eligibility turns on
  // whether the successor is an AI agent (task f4b40af3).
  answerMemberWrites(LIST, { seat: { id: 'member-1', user: { isAIAgent: false } } })
  mockRedis.invalidate.userListsAllVersions.mockResolvedValue(undefined as never)
})

describe('transferListOwnership (task 359ca48f)', () => {
  it('moves ownership and removes both membership rows in a single transaction', async () => {
    const result = await transferListOwnership({
      listId: 'list-1',
      currentUserId: 'owner-1',
      newOwnerId: 'new-owner-1',
    })

    expect(result).toEqual({ ok: true })
    expect(handedOver()).toMatchObject([
      { where: [{ id: 'list-1' }], args: [{ ownerId: 'new-owner-1' }], inTransaction: true },
    ])
    // The new owner's row goes because they are the owner now; the old owner's
    // goes because "Transfer Ownership & Leave" is one action, not two calls.
    expect(prisma8.calls('ListMember.deleteAndCount')).toMatchObject([
      { where: [{ listId: 'list-1' }, { userId: { in: ['new-owner-1', 'owner-1'] } }], inTransaction: true },
    ])
  })

  it('invalidates the lists cache for BOTH the old and the new owner', async () => {
    await transferListOwnership({
      listId: 'list-1',
      currentUserId: 'owner-1',
      newOwnerId: 'new-owner-1',
    })

    expect(mockRedis.invalidate.userListsAllVersions).toHaveBeenCalledWith('owner-1')
    expect(mockRedis.invalidate.userListsAllVersions).toHaveBeenCalledWith('new-owner-1')
    expect(mockRedis.invalidate.userListsAllVersions).toHaveBeenCalledTimes(2)
  })

  it('still reports success when cache invalidation fails', async () => {
    mockRedis.invalidate.userListsAllVersions.mockRejectedValue(new Error('redis down') as never)

    const result = await transferListOwnership({
      listId: 'list-1',
      currentUserId: 'owner-1',
      newOwnerId: 'new-owner-1',
    })

    // The transfer is committed. A cold cache is not a reason to tell the
    // caller the transfer failed and have them retry it.
    expect(result).toEqual({ ok: true })
  })

  it('400s a missing newOwnerId without touching the database', async () => {
    const result = await transferListOwnership({
      listId: 'list-1',
      currentUserId: 'owner-1',
      newOwnerId: '',
    })

    expect(result).toMatchObject({ ok: false, status: 400 })
    expect(handedOver()).toEqual([])
  })

  it('404s a list that does not exist', async () => {
    prisma8.answer('TaskList.first', null)

    const result = await transferListOwnership({
      listId: 'nope',
      currentUserId: 'owner-1',
      newOwnerId: 'new-owner-1',
    })

    expect(result).toMatchObject({ ok: false, status: 404 })
    expect(handedOver()).toEqual([])
  })

  it('403s an admin who is not the owner', async () => {
    const result = await transferListOwnership({
      listId: 'list-1',
      currentUserId: 'admin-1',
      newOwnerId: 'new-owner-1',
    })

    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(handedOver()).toEqual([])
  })

  it('403s the owner of the list’s PROJECT, who is not the list owner', async () => {
    // getUserRoleInList resolves a project owner to "admin", deliberately, so
    // owning the board must not confer the power to hand away someone's list.
    prisma8.answer('TaskList.first', {
      ...LIST,
      projectId: 'proj-1',
      project: { id: 'proj-1', ownerId: 'project-owner-1', members: [], lists: [] },
    })

    const result = await transferListOwnership({
      listId: 'list-1',
      currentUserId: 'project-owner-1',
      newOwnerId: 'new-owner-1',
    })

    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(handedOver()).toEqual([])
  })

  it('400s a successor who is not already a member of the list', async () => {
    prisma8.answer('ListMember.first', null)

    const result = await transferListOwnership({
      listId: 'list-1',
      currentUserId: 'owner-1',
      newOwnerId: 'stranger-1',
    })

    expect(result).toMatchObject({ ok: false, status: 400 })
    expect(handedOver()).toEqual([])
  })

  it('treats a transfer to yourself as a real no-op, not a silent self-removal', async () => {
    // The legacy route answered 200 here and called this a no-op, but it was
    // not one: it wrote the ownerId already in place and then deleted the
    // caller's own membership row. The 200 stays; the stray delete goes.
    const result = await transferListOwnership({
      listId: 'list-1',
      currentUserId: 'owner-1',
      newOwnerId: 'owner-1',
    })

    expect(result).toEqual({ ok: true })
    expect(handedOver()).toEqual([])
  })
})

/**
 * Task f4b40af3 — the successor picker, and the rule it shares with the
 * transfer above.
 *
 * The point of putting this on the server is that the eligibility rule exists
 * ONCE. So the tests that matter are not just "the GET filters agents out" but
 * "the POST refuses the one the GET hid" — two answers that could drift apart
 * are the failure this route exists to prevent.
 */
describe('listEligibleNewOwners (task f4b40af3)', () => {
  const person = (id: string) => ({
    userId: id,
    role: 'member',
    user: {
      id,
      name: id,
      email: `${id}@example.com`,
      image: null,
      isAIAgent: false,
      aiAgentType: null,
    },
  })

  const agent = (id: string) => ({
    userId: id,
    role: 'member',
    user: {
      id,
      name: id,
      email: `${id}@${BRAND.agentEmailDomain}`,
      image: null,
      isAIAgent: true,
      aiAgentType: 'claude',
    },
  })

  function listWithMembers(members: unknown[]) {
    prisma8.answer('TaskList.first', { ...LIST, listMembers: members })
  }

  it('returns the members the owner may hand the list to', async () => {
    listWithMembers([person('alice'), person('bob')])

    const result = await listEligibleNewOwners({ listId: 'list-1', currentUserId: 'owner-1' })

    expect(result).toMatchObject({ ok: true })
    expect((result as { eligibleOwners: Array<{ id: string }> }).eligibleOwners.map(u => u.id))
      .toEqual(['alice', 'bob'])
  })

  it('carries the fields a picker needs to render a row', async () => {
    listWithMembers([person('alice')])

    const result = await listEligibleNewOwners({ listId: 'list-1', currentUserId: 'owner-1' })

    expect((result as { eligibleOwners: unknown[] }).eligibleOwners[0]).toEqual({
      id: 'alice',
      name: 'alice',
      email: 'alice@example.com',
      image: null,
      isAIAgent: false,
      aiAgentType: null,
    })
  })

  it('excludes AI-agent members, which cannot answer for a list they own', async () => {
    listWithMembers([person('alice'), agent('ai-agent-claude')])

    const result = await listEligibleNewOwners({ listId: 'list-1', currentUserId: 'owner-1' })

    expect((result as { eligibleOwners: Array<{ id: string }> }).eligibleOwners.map(u => u.id))
      .toEqual(['alice'])
  })

  it('excludes pending invitees by reading membership only', async () => {
    // Someone invited but not yet joined has no listMembers row, so there is no
    // filter to forget here — the query cannot see them in the first place.
    listWithMembers([person('alice')])

    const result = await listEligibleNewOwners({ listId: 'list-1', currentUserId: 'owner-1' })

    expect((result as { eligibleOwners: Array<{ id: string }> }).eligibleOwners.map(u => u.id))
      .toEqual(['alice'])
    expect(prisma8.calls('TaskList.first')).toMatchObject([{ where: [{ id: 'list-1' }] }])
    expect(Object.keys(prisma8.calls('TaskList.first')[0].include!)).toEqual(['listMembers'])
  })

  it('excludes the owner themselves — a transfer to yourself is not an option', async () => {
    listWithMembers([person('owner-1'), person('alice')])

    const result = await listEligibleNewOwners({ listId: 'list-1', currentUserId: 'owner-1' })

    expect((result as { eligibleOwners: Array<{ id: string }> }).eligibleOwners.map(u => u.id))
      .toEqual(['alice'])
  })

  it('403s an admin who is not the owner, so it doubles as the button probe', async () => {
    listWithMembers([person('alice')])

    const result = await listEligibleNewOwners({ listId: 'list-1', currentUserId: 'admin-1' })

    expect(result).toMatchObject({ ok: false, status: 403 })
  })

  it('404s a list that does not exist', async () => {
    prisma8.answer('TaskList.first', null)

    const result = await listEligibleNewOwners({ listId: 'nope', currentUserId: 'owner-1' })

    expect(result).toMatchObject({ ok: false, status: 404 })
  })

  it('returns an empty list, not an error, when the owner is the only member', async () => {
    // The client needs to tell "you have nobody to hand this to" apart from
    // "you may not do this", and render a different thing for each.
    listWithMembers([])

    const result = await listEligibleNewOwners({ listId: 'list-1', currentUserId: 'owner-1' })

    expect(result).toEqual({ ok: true, eligibleOwners: [] })
  })

  it('refuses on TRANSFER the agent member it hid from the picker', async () => {
    // The two must not disagree: a successor the picker excludes must not be
    // accepted by the transfer, or the rule is only advisory.
    prisma8.answer('ListMember.first', { id: 'member-ai', user: { isAIAgent: true } })

    const result = await transferListOwnership({
      listId: 'list-1',
      currentUserId: 'owner-1',
      newOwnerId: 'ai-agent-claude',
    })

    expect(result).toMatchObject({ ok: false, status: 400 })
    expect(handedOver()).toEqual([])
  })
})

describe('a transfer announces the old owner leaving (spec §5.2 step 6)', () => {
  it('announces the removal against the roster before the transfer', async () => {
    prisma8.answer('TaskList.first', {
      ...LIST, name: 'Work', color: '#000', isVirtual: false, listMembers: [{ userId: 'new-owner-1' }],
    })

    await transferListOwnership({ listId: 'list-1', currentUserId: 'owner-1', newOwnerId: 'new-owner-1' })

    expect(announceListMemberRemoved).toHaveBeenCalledWith({
      list: expect.objectContaining({ id: 'list-1', ownerId: 'owner-1' }),
      member: { id: 'owner-1' },
      actor: { id: 'owner-1' },
    })
  })
})

