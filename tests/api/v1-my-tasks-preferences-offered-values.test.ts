/**
 * RED for AWTD-1324.
 *
 * The My Tasks settings offered "Recently completed" (sortBy completedAt),
 * "This calendar week" and "This calendar month" — the shared list options —
 * but PATCH /api/v1/users/me/my-tasks-preferences rejects all three with a
 * 400, which the hook only logged. The choice applied, then vanished on
 * reload. iOS offers only what the API accepts; web now does the same.
 *
 * Also: with nothing saved, GET answered sortBy "priority" while the web hook
 * and iOS both default to "auto", so the active-filter indicator lit up for
 * users who had set nothing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async () => ({ myTasksPreferences: null })),
      update: vi.fn(async ({ data }: { data: { myTasksPreferences: string } }) => data),
    },
  },
}))
vi.mock('@/lib/sse-utils', () => ({ broadcastToUsers: vi.fn() }))
vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {}
  class ForbiddenError extends Error {}
  return {
    authenticateAPI: vi.fn(async () => ({ userId: 'u1', source: 'session', scopes: ['*'], clientId: null })),
    requireScopes: vi.fn(),
    UnauthorizedError,
    ForbiddenError,
    getDeprecationWarning: vi.fn(() => null),
  }
})

const { GET, PATCH } = await import('@/app/api/v1/users/me/my-tasks-preferences/route')
const { coreGroups, fallbackGroups } = await import('@/components/list-settings/sort-and-filter-groups')
const { setProjectViewCore } = await import('@/lib/project-view')
const { loadCoreRules } = await import('@/lib/core-rules/wasm')
const { myTasksPatch, myTasksView } = await import('@/lib/my-tasks-preferences')

/** Every value My Tasks' Sort & Filters can save, by field: core's rows, and those drawn before it has loaded. */
function offeredBy(groupsOf: typeof coreGroups) {
  const groups = groupsOf({
    surface: 'myTasks',
    values: myTasksView({}),
    namedLists: [{ id: 'l1', name: 'Home' }],
    customStates: null,
    policyStated: false,
  })
  return Object.fromEntries((groups ?? []).map(group => [
    group.field,
    group.kind === 'single' ? group.picks.map(pick => pick.value) : group.multi.toggles.map(toggle => toggle.value ?? ''),
  ]))
}
setProjectViewCore(loadCoreRules()!.runJson)
const offers = { core: offeredBy(coreGroups), fallback: offeredBy(fallbackGroups) }

const patch = (body: unknown) =>
  PATCH(
    new NextRequest('http://t/api/v1/users/me/my-tasks-preferences', {
      method: 'PATCH',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    }),
    { params: Promise.resolve({}) } as never,
  )

beforeEach(() => vi.clearAllMocks())

describe('My Tasks offers only what the API stores (AWTD-1324)', () => {
  it.each(['core', 'fallback'] as const)('every value the %s rows offer is accepted', async from => {
    // All nine, so it cannot pass by offering nothing.
    expect(Object.keys(offers[from])).toHaveLength(9)
    const rejected: string[] = []
    for (const [field, values] of Object.entries(offers[from])) {
      expect(values.length, field).toBeGreaterThan(2)
      for (const value of values) {
        if ((await patch(myTasksPatch({ [field]: value }))).status !== 200) rejected.push(`${field}=${value}`)
      }
    }
    expect(rejected).toEqual([])
  })

  it('with nothing saved, GET answers the same sort the clients default to', async () => {
    const res = await GET(new NextRequest('http://t/api/v1/users/me/my-tasks-preferences'), { params: Promise.resolve({}) } as never)
    expect((await res.json()).sortBy).toBe('auto')
  })
})

describe("ADEV-1556: My Tasks stores a list's other sorts and filters", () => {
  const stored = async () => {
    const { prisma } = await import('@/lib/prisma')
    return JSON.parse(vi.mocked(prisma.user.update).mock.calls[0][0].data.myTasksPreferences as string)
  }

  it.each(['createdAt', 'completedAt'])('sorts by %s', async sortBy => {
    expect((await patch({ sortBy })).status).toBe(200)
    expect(await stored()).toMatchObject({ sortBy })
  })

  it('keeps the filters an older app leaves out', async () => {
    const { prisma } = await import('@/lib/prisma')
    const filters = { filterAssignedBy: 'current_user', filterHiddenStatuses: 'waiting', filterRepeating: 'daily', filterInLists: 'list:l1' }
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({ myTasksPreferences: JSON.stringify(filters) } as never)
    expect((await patch({ filterDueDate: 'today', filterRepeating: 'all' })).status).toBe(200)
    expect(await stored()).toMatchObject({ ...filters, filterDueDate: 'today', filterRepeating: 'all' })
  })

  it('ADEV-1741: keeps "Assigned to me by others" when a write leaves it out, and answers it', async () => {
    const { prisma } = await import('@/lib/prisma')
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({ myTasksPreferences: JSON.stringify({ includeAssigned: 'recent' }) } as never)
    const res = await patch({ filterDueDate: 'today' })
    expect(await res.json()).toMatchObject({ includeAssigned: 'recent', filterDueDate: 'today' })
    expect(await stored()).toMatchObject({ includeAssigned: 'recent', filterDueDate: 'today' })
  })

  it.each(['sometimes', '', null, ['all']])('ADEV-1741: refuses includeAssigned %o', async includeAssigned => {
    expect((await patch({ includeAssigned })).status).toBe(400)
  })

  it.each(['filterAssignedBy', 'filterHiddenStatuses', 'filterRepeating', 'filterInLists'])('refuses a %s that is not text', async field => {
    expect((await patch({ [field]: ['x'] })).status).toBe(400)
  })
})

describe('AWTD-1583: windows and orders retired from every client are mapped, never refused', () => {
  it('accepts a retired value from an older tab and stores the nearest current one', async () => {
    const { prisma } = await import('@/lib/prisma')
    const res = await patch({ filterDueDate: 'tomorrow', sortBy: 'assignee' })
    expect(res.status).toBe(200)
    const stored = JSON.parse(vi.mocked(prisma.user.update).mock.calls[0][0].data.myTasksPreferences as string)
    expect(stored).toMatchObject({ filterDueDate: 'this_week', sortBy: 'auto' })
  })

  it('answers a saved retired value as the nearest current one', async () => {
    const { prisma } = await import('@/lib/prisma')
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      myTasksPreferences: JSON.stringify({ filterDueDate: 'this_calendar_month', sortBy: 'incomplete', filterPriority: [3] }),
    } as never)
    const res = await GET(new NextRequest('http://t/api/v1/users/me/my-tasks-preferences'), { params: Promise.resolve({}) } as never)
    expect(await res.json()).toMatchObject({ filterDueDate: 'this_month', sortBy: 'auto', filterPriority: [3] })
  })

  it('no longer offers them', () => {
    const offered = Object.values(offers).flatMap(({ sortBy, filterDueDate }) => [...sortBy, ...filterDueDate])
    for (const retired of ['tomorrow', 'this_calendar_week', 'this_calendar_month', 'assignee', 'completed', 'incomplete']) {
      expect(offered).not.toContain(retired)
    }
  })
})
