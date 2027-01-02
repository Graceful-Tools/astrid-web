/**
 * ADEV-902 (web half of ADEV-899): when someone's membership of a list ends, a
 * delta sync must tell THEM the list is gone. Without a tombstone, clients keep
 * the list with its old roster and tasks until the next full pass.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const recordDeletion = vi.hoisted(() => vi.fn())

vi.mock('@/lib/sse-utils', () => ({ broadcastToUsers: vi.fn(), sendEventToUser: vi.fn() }))
vi.mock('@/lib/list-member-operations', () => ({
  invalidateMemberCache: vi.fn(),
  invalidateMemberCaches: vi.fn(),
}))
vi.mock('@/lib/deletion-log', () => ({ recordDeletion }))

import { removeListMember, announceListMemberRemoved } from '@/services/list-member.service'
import { answerMemberWrites } from '@/tests/helpers/fake-list-writes'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

const list = {
  id: 'list-1',
  name: 'Shared',
  ownerId: 'owner-1',
  isVirtual: false,
  listMembers: [{ userId: 'owner-1' }, { userId: 'member-1' }],
}

beforeEach(() => {
  vi.clearAllMocks()
  // The list is in no project, so the seat was their only way in (ADEV-1581).
  answerMemberWrites(list)
})

describe('list membership ending sends a list tombstone (ADEV-902, ADEV-899)', () => {
  it('removeListMember tombstones the list for the removed user only', async () => {
    await removeListMember({ list, member: { id: 'member-1' }, actor: { id: 'owner-1' } })
    expect(recordDeletion).toHaveBeenCalledWith('list', 'list-1', ['member-1'])
  })

  it('announceListMemberRemoved (leave, ownership transfer) tombstones too', async () => {
    await announceListMemberRemoved({ list, member: { id: 'member-1' }, actor: { id: 'member-1' } })
    expect(recordDeletion).toHaveBeenCalledWith('list', 'list-1', ['member-1'])
  })

  it('writes no tombstone when there was no membership to remove', async () => {
    prisma8.answer('ListMember.deleteAndCount', 0)
    await removeListMember({ list, member: { id: 'ghost' }, actor: { id: 'owner-1' } })
    expect(recordDeletion).not.toHaveBeenCalled()
  })
})
