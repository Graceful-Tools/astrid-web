/**
 * Task e0613ae5 — third slice of collapsing the duplicated legacy↔v1 routes.
 *
 * `PATCH /api/lists/:id/favorite` and its v1 twin were, again, two independent
 * copies of the same rule: access check, toggle, refetch with relations,
 * resolve `defaultAssignee`, hydrate per-user favorite state. Same treatment as
 * snooze and dismiss — the rule moves to lib/, each route keeps its own auth
 * and response shape.
 *
 * Two details worth pinning, because both are the kind of thing an extraction
 * silently loses:
 *   - `defaultAssigneeId` can hold the sentinel string "unassigned", which is
 *     NOT a user id. Looking it up would be a guaranteed miss on every list
 *     that uses the sentinel.
 *   - access is owner OR member; a list the user cannot see must 404 rather
 *     than toggling a favorite row for a list they have no business favoriting.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/favorites', () => ({
  toggleFavorite: vi.fn(),
  hydrateSingleListFavorite: vi.fn(),
}))

import { setListFavorite } from '@/lib/list-favorite'
import { toggleFavorite, hydrateSingleListFavorite } from '@/lib/favorites'
import { prisma8, type FakeCall } from '@/tests/helpers/fake-prisma8'

/** The access check, which reads only the id, and then the list as it is sent back. */
const accessCheck = vi.fn()
const refreshedList = vi.fn()
const mockToggle = vi.mocked(toggleFavorite)
const mockHydrate = vi.mocked(hydrateSingleListFavorite)

const LIST = { id: 'list-1', name: 'Work', ownerId: 'owner-1', defaultAssigneeId: null }

beforeEach(() => {
  vi.clearAllMocks()
  prisma8.reset()
  prisma8.answer('TaskList.first', (call: FakeCall) => call.select ? accessCheck(call) : refreshedList(call))
  accessCheck.mockReturnValue({ id: LIST.id })
  refreshedList.mockReturnValue({ ...LIST })
})

describe('setListFavorite (task e0613ae5)', () => {
  it('toggles and returns the refreshed list', async () => {
    const result = await setListFavorite({ userId: 'owner-1', listId: 'list-1', isFavorite: true })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(mockToggle).toHaveBeenCalledWith('owner-1', 'list-1', true)
    expect(mockHydrate).toHaveBeenCalled()
    expect(result.list).toMatchObject({ id: 'list-1' })
  })

  it('404s a list the user can neither own nor see, without toggling anything', async () => {
    accessCheck.mockReturnValue(null)

    const result = await setListFavorite({ userId: 'stranger', listId: 'list-1', isFavorite: true })

    expect(result).toMatchObject({ ok: false, status: 404 })
    expect(mockToggle).not.toHaveBeenCalled()
  })

  it('checks access as owner OR member, of the list or its project', async () => {
    await setListFavorite({ userId: 'u-9', listId: 'list-1', isFavorite: false })

    expect(accessCheck.mock.calls[0][0].where).toEqual([
      { id: 'list-1' },
      { or: [
        { ownerId: { eq: 'u-9' } },
        { listMembers: { some: { userId: 'u-9' } } },
        { project: { some: { ownerId: 'u-9' } } },
        { project: { some: { members: { some: { userId: 'u-9' } } } } },
      ] },
    ])
  })

  it('resolves a real defaultAssignee', async () => {
    refreshedList.mockReturnValue({ ...LIST, defaultAssigneeId: 'user-7' })
    prisma8.answer('User.first', { id: 'user-7', name: 'Sam' })

    const result = await setListFavorite({ userId: 'owner-1', listId: 'list-1', isFavorite: true })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect((result.list as { defaultAssignee: unknown }).defaultAssignee).toMatchObject({ id: 'user-7' })
  })

  it('does NOT look up the "unassigned" sentinel as a user id', async () => {
    // "unassigned" is a sentinel, not an id. Querying it is a guaranteed miss
    // and an avoidable round trip on every list that uses it.
    refreshedList.mockReturnValue({ ...LIST, defaultAssigneeId: 'unassigned' })

    const result = await setListFavorite({ userId: 'owner-1', listId: 'list-1', isFavorite: true })

    expect(prisma8.calls('User.first')).toEqual([])
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect((result.list as { defaultAssignee: unknown }).defaultAssignee).toBeNull()
  })

  it('reports a 500 rather than throwing when the refetch comes back empty', async () => {
    refreshedList.mockReturnValue(null)

    const result = await setListFavorite({ userId: 'owner-1', listId: 'list-1', isFavorite: true })

    expect(result).toMatchObject({ ok: false, status: 500 })
  })
})
