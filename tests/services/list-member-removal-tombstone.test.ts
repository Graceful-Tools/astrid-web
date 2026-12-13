/**
 * ADEV-902 (web half of ADEV-899): a delta list sync must carry a tombstone
 * when someone's membership of a list ends, so a client drops a public list
 * it can still read (GET /lists/:id answers 200 for public lists) without
 * waiting for the next full pass.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { recordDeletion, deleteMany } = vi.hoisted(() => ({
  recordDeletion: vi.fn(async () => undefined),
  deleteMany: vi.fn(),
}))

vi.mock('@/lib/deletion-log', () => ({ recordDeletion }))
vi.mock('@/lib/prisma', () => ({ prisma: { listMember: { deleteMany } } }))
vi.mock('@/lib/lists/v1-list-shape', () => ({ broadcastListEvent: vi.fn() }))
vi.mock('@/lib/sse-utils', () => ({ broadcastToUsers: vi.fn(), sendEventToUser: vi.fn() }))
vi.mock('@/lib/list-member-operations', () => ({
  invalidateMemberCache: vi.fn(async () => undefined),
  invalidateMemberCaches: vi.fn(async () => undefined),
}))

import { removeListMember } from '@/services/list-member.service'

const list = {
  id: 'list-1',
  name: 'Public list',
  ownerId: 'owner',
  isVirtual: false,
  listMembers: [{ userId: 'owner' }, { userId: 'bob' }],
}

describe('list member removal tombstone (ADEV-902, ADEV-899)', () => {
  beforeEach(() => {
    recordDeletion.mockClear()
    deleteMany.mockReset()
  })

  it('records a list tombstone for the removed member only', async () => {
    deleteMany.mockResolvedValue({ count: 1 })
    await removeListMember({ list, member: { id: 'bob' }, actor: { id: 'owner' } })
    expect(recordDeletion).toHaveBeenCalledWith('list', 'list-1', ['bob'])
  })

  it('records nothing when there was no membership to remove', async () => {
    deleteMany.mockResolvedValue({ count: 0 })
    await removeListMember({ list, member: { id: 'bob' }, actor: { id: 'owner' } })
    expect(recordDeletion).not.toHaveBeenCalled()
  })
})
