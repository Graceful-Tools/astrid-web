/**
 * ADEV-902 (web half of ADEV-899): when someone's membership of a list ends, a
 * delta sync must tell THEM the list is gone. Without a tombstone, clients keep
 * the list with its old roster and tasks until the next full pass.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const recordDeletion = vi.hoisted(() => vi.fn())

vi.mock('@/lib/prisma', () => ({
  prisma: {
    // The member's own agents are looked up in the same transaction (ADEV-1374); none here.
    async $transaction(run: (tx: unknown) => unknown) { return run(this) },
    user: { findMany: async () => [] },
    listMember: { deleteMany: vi.fn() },
    // The list is in no project, so the seat was their only way in (ADEV-1581).
    taskList: { findUnique: async () => ({ project: null }), updateMany: vi.fn() },
  },
}))
vi.mock('@/lib/sse-utils', () => ({ broadcastToUsers: vi.fn(), sendEventToUser: vi.fn() }))
vi.mock('@/lib/list-member-operations', () => ({
  invalidateMemberCache: vi.fn(),
  invalidateMemberCaches: vi.fn(),
}))
vi.mock('@/lib/deletion-log', () => ({ recordDeletion }))

import { prisma } from '@/lib/prisma'
import { removeListMember, announceListMemberRemoved } from '@/services/list-member.service'

const list = {
  id: 'list-1',
  name: 'Shared',
  ownerId: 'owner-1',
  isVirtual: false,
  listMembers: [{ userId: 'owner-1' }, { userId: 'member-1' }],
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('list membership ending sends a list tombstone (ADEV-902, ADEV-899)', () => {
  it('removeListMember tombstones the list for the removed user only', async () => {
    vi.mocked(prisma.listMember.deleteMany).mockResolvedValue({ count: 1 } as never)
    await removeListMember({ list, member: { id: 'member-1' }, actor: { id: 'owner-1' } })
    expect(recordDeletion).toHaveBeenCalledWith('list', 'list-1', ['member-1'])
  })

  it('announceListMemberRemoved (leave, ownership transfer) tombstones too', async () => {
    await announceListMemberRemoved({ list, member: { id: 'member-1' }, actor: { id: 'member-1' } })
    expect(recordDeletion).toHaveBeenCalledWith('list', 'list-1', ['member-1'])
  })

  it('writes no tombstone when there was no membership to remove', async () => {
    vi.mocked(prisma.listMember.deleteMany).mockResolvedValue({ count: 0 } as never)
    await removeListMember({ list, member: { id: 'ghost' }, actor: { id: 'owner-1' } })
    expect(recordDeletion).not.toHaveBeenCalled()
  })
})
