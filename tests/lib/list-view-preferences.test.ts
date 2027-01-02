/**
 * Task aa4e7eb0 — sort and filters are per-principal, not per-list.
 *
 * They were columns on the shared `TaskList` row, so changing a filter on a
 * shared list changed it for every member. Jon, 2026-09-13: "THERE SHOULD BE
 * NO SHARED SAVED FILTERS. only AI AGENTS and HUMANS."
 *
 * Keyed on `userId`, which is what that means: an AI agent is a `User` row, so
 * an agent's saved filter is its own exactly like a person's, through one
 * mechanism rather than a special case per kind of principal.
 *
 * The case that matters most is the last one here: two principals, one list,
 * each seeing their own filters. That is the bug, stated as a test.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/redis', () => ({
  RedisCache: { invalidate: { userListsAllVersions: vi.fn() } },
}))

import {
  LIST_VIEW_PREFERENCE_FIELDS,
  hydrateListViewPreferences,
  hydrateSingleListViewPreferences,
  saveListViewPreferences,
  splitListViewPreferences,
} from '@/lib/list-view-preferences'
import { RedisCache } from '@/lib/redis'
import { prisma8, type FakeCall } from '@/tests/helpers/fake-prisma8'

const mockRedis = vi.mocked(RedisCache, true)

const HUMAN = 'user-1'
const AGENT = 'ai-agent-claude'

beforeEach(() => {
  vi.clearAllMocks()
  prisma8.reset()
  prisma8.answer('UserListViewPreference.upsert', {})
  mockRedis.invalidate.userListsAllVersions.mockResolvedValue(undefined as never)
})

describe('splitListViewPreferences (task aa4e7eb0)', () => {
  it('routes sort and filters to the viewer, and everything else to the list', () => {
    const { viewPreferences, rest } = splitListViewPreferences({
      name: 'Work',
      sortBy: 'priority',
      filterCompletion: 'hide',
      privacy: 'PRIVATE',
    })

    expect(viewPreferences).toEqual({ sortBy: 'priority', filterCompletion: 'hide' })
    expect(rest).toEqual({ name: 'Work', privacy: 'PRIVATE' })
  })

  it('leaves manualSortOrder with the LIST, not the viewer', () => {
    // The hand-arranged order is shared — people arrange a shared list
    // together. Only the decision to sort by it is personal.
    const { viewPreferences, rest } = splitListViewPreferences({
      manualSortOrder: ['t1', 't2'],
      sortBy: 'manual',
    })

    expect(viewPreferences).toEqual({ sortBy: 'manual' })
    expect(rest).toEqual({ manualSortOrder: ['t1', 't2'] })
  })

  it('leaves isVirtual and virtualListType with the list', () => {
    // They say what kind of thing the list is, not how you are looking at it.
    const { viewPreferences, rest } = splitListViewPreferences({
      isVirtual: true,
      virtualListType: 'today',
    })

    expect(viewPreferences).toEqual({})
    expect(rest).toEqual({ isVirtual: true, virtualListType: 'today' })
  })

  it('returns only the keys actually present', () => {
    // Clients round-trip whole list objects. Treating an absent key as "clear
    // it" would have one client's save wipe a filter it never knew about.
    const { viewPreferences } = splitListViewPreferences({ sortBy: 'dueDate' })

    expect(Object.keys(viewPreferences)).toEqual(['sortBy'])
  })

  it('keeps an explicit null, which means the user cleared that filter', () => {
    const { viewPreferences } = splitListViewPreferences({ filterAssignee: null })

    expect(viewPreferences).toEqual({ filterAssignee: null })
  })

  it('covers every field the schema calls a view preference', () => {
    const body = Object.fromEntries(LIST_VIEW_PREFERENCE_FIELDS.map(f => [f, 'x']))

    const { viewPreferences, rest } = splitListViewPreferences(body)

    expect(Object.keys(viewPreferences).sort()).toEqual([...LIST_VIEW_PREFERENCE_FIELDS].sort())
    expect(rest).toEqual({})
  })

  it('AWTD-1259: routes the project-field filter to the caller, not the shared list', () => {
    const { viewPreferences, rest } = splitListViewPreferences({ filterProjectField: 'area:opt-web', name: 'Board' })

    expect(viewPreferences).toEqual({ filterProjectField: 'area:opt-web' })
    expect(rest).toEqual({ name: 'Board' })
  })
})

describe('saveListViewPreferences (task aa4e7eb0)', () => {
  it('upserts on (userId, listId)', async () => {
    await saveListViewPreferences({
      userId: HUMAN,
      listId: 'list-1',
      preferences: { sortBy: 'priority' },
    })

    expect(prisma8.calls('UserListViewPreference.upsert')[0].args).toEqual([{
      conflictOn: ['userId', 'listId'],
      create: { userId: HUMAN, listId: 'list-1', sortBy: 'priority' },
      update: { sortBy: 'priority' },
    }])
  })

  it('evicts no cached list set — preferences are hydrated after the cache read (AWTD-1320)', async () => {
    // Both GET /api/lists and GET /api/v1/lists overlay the viewer's
    // preferences AFTER reading the shared cached rows, so the cached payload
    // never holds them. Evicting it only forced a cold reload.
    await saveListViewPreferences({
      userId: HUMAN,
      listId: 'list-1',
      preferences: { sortBy: 'priority' },
    })

    expect(mockRedis.invalidate.userListsAllVersions).not.toHaveBeenCalled()
  })

  it('writes nothing when there is nothing to write', async () => {
    await saveListViewPreferences({ userId: HUMAN, listId: 'list-1', preferences: {} })

    expect(prisma8.calls('UserListViewPreference.upsert')).toEqual([])
  })

  it('treats an AI agent as an ordinary principal', async () => {
    await saveListViewPreferences({
      userId: AGENT,
      listId: 'list-1',
      preferences: { filterCompletion: 'hide' },
    })

    expect(prisma8.calls('UserListViewPreference.upsert')[0].args).toMatchObject([
      { create: { userId: AGENT, listId: 'list-1', filterCompletion: 'hide' } },
    ])
  })
})

describe('hydrateListViewPreferences (task aa4e7eb0)', () => {
  it('overlays the viewer’s stored values onto the list', async () => {
    prisma8.answer('UserListViewPreference.all', [
      { listId: 'list-1', sortBy: 'priority', filterCompletion: 'hide' },
    ])

    const lists = [{ id: 'list-1', sortBy: 'created', filterCompletion: 'show' }]
    await hydrateListViewPreferences(lists, HUMAN)

    expect(lists[0]).toMatchObject({ sortBy: 'priority', filterCompletion: 'hide' })
  })

  it('leaves the list’s own values in place for someone with no preference', async () => {
    // The shared columns are kept as the list's default view, which is what
    // makes this migration additive: an untouched list looks as it always did.
    const lists = [{ id: 'list-1', sortBy: 'created', filterCompletion: 'show' }]

    await hydrateListViewPreferences(lists, HUMAN)

    expect(lists[0]).toMatchObject({ sortBy: 'created', filterCompletion: 'show' })
  })

  it('honours a stored null as "this filter is cleared"', async () => {
    // Not the same as having no preference: the user turned the list's default
    // filter off, and that has to win over the shared column.
    prisma8.answer('UserListViewPreference.all', [
      { listId: 'list-1', sortBy: null, filterCompletion: null },
    ])

    const lists = [{ id: 'list-1', sortBy: 'created', filterCompletion: 'show' }]
    await hydrateListViewPreferences(lists, HUMAN)

    expect(lists[0].sortBy).toBeNull()
    expect(lists[0].filterCompletion).toBeNull()
  })

  it('does not touch manualSortOrder', async () => {
    prisma8.answer('UserListViewPreference.all', [{ listId: 'list-1', sortBy: 'manual' }])

    const lists = [
      { id: 'list-1', sortBy: 'created', manualSortOrder: ['t1', 't2'] } as Record<string, unknown> &
        { id: string },
    ]
    await hydrateListViewPreferences(lists, HUMAN)

    expect(lists[0].manualSortOrder).toEqual(['t1', 't2'])
    expect(lists[0].sortBy).toBe('manual')
  })

  it('reads in one query for many lists, and none for zero', async () => {
    await hydrateListViewPreferences([], HUMAN)
    expect(prisma8.calls('UserListViewPreference.all')).toEqual([])

    await hydrateListViewPreferences(
      [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
      HUMAN
    )
    expect(prisma8.calls('UserListViewPreference.all').map(call => call.where)).toEqual([
      [{ userId: HUMAN }, { listId: { in: ['a', 'b', 'c'] } }],
    ])
  })

  it('hydrates a single list the same way', async () => {
    prisma8.answer('UserListViewPreference.first', { listId: 'list-1', filterPriority: '3' })

    const list = { id: 'list-1', filterPriority: '0' }
    await hydrateSingleListViewPreferences(list, HUMAN)

    expect(list.filterPriority).toBe('3')
  })

  it('THE BUG: two principals on one list each see their own filters', async () => {
    // A human and an AI agent share a list whose stored default hides nothing.
    // Before this change both read the same column, so whichever of them saved
    // last decided what the other saw.
    const shared = () => ({ id: 'list-1', sortBy: 'created', filterCompletion: 'show' })

    prisma8.answer('UserListViewPreference.all', (call: FakeCall) =>
      (call.where[0] as { userId: string }).userId === HUMAN
        ? [{ listId: 'list-1', sortBy: 'priority', filterCompletion: 'hide' }]
        : [{ listId: 'list-1', sortBy: 'dueDate', filterCompletion: 'show' }])

    const humanView = await hydrateListViewPreferences([shared()], HUMAN)
    const agentView = await hydrateListViewPreferences([shared()], AGENT)

    expect(humanView[0]).toMatchObject({ sortBy: 'priority', filterCompletion: 'hide' })
    expect(agentView[0]).toMatchObject({ sortBy: 'dueDate', filterCompletion: 'show' })
  })
})
