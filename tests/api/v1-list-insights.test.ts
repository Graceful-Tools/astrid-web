/**
 * GET /api/v1/lists/:id/insights (AWTD-1329) — the wiring around the pure
 * computation in lib/list-insights.ts: who may read it, which inputs it
 * accepts, and that a board gets its lanes in column order.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const checkInsightsRate = vi.hoisted(() => vi.fn())

vi.mock('@/lib/rate-limiter', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/rate-limiter')>()),
  insightsRateLimiter: { checkRateLimitByKeyAsync: checkInsightsRate },
}))
vi.mock('@/lib/api-auth-wrapper', () => ({
  withAuth: (_opts: unknown, handler: (...args: unknown[]) => unknown) =>
    (req: NextRequest, ctx: unknown) =>
      handler(req, { userId: 'member-1', scopes: ['lists:read'], source: 'oauth' }, ctx),
}))

import { GET } from '@/app/api/v1/lists/[id]/insights/route'
import { RedisCache } from '@/lib/redis'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

const ctx = { params: Promise.resolve({ id: 'list-1' }) } as never
const get = (query = '') => GET(new NextRequest(`http://localhost/api/v1/lists/list-1/insights${query}`) as never, ctx)

const LIST = {
  id: 'list-1',
  ownerId: 'owner-1',
  privacy: 'PRIVATE',
  projectId: null,
  listMembers: [{ userId: 'member-1', role: 'member' }],
  project: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma8.reset()
  prisma8.answer('TaskList.first', LIST)
  prisma8.answer('Task.all', [
    { id: 't1', createdAt: new Date(), creatorId: 'member-1', completed: false, completedAt: null, repeating: 'never' },
  ])
  prisma8.answer('TaskEvent.all', [])
  prisma8.answer('Comment.all', [])
  prisma8.answer('Project.first', null)
  prisma8.answer('User.all', [{ id: 'member-1', name: 'Member', image: null, isAIAgent: false }])
  checkInsightsRate.mockResolvedValue({ allowed: true, remaining: 29, resetTime: Date.now() + 60_000, total: 30 })
})

describe('GET /api/v1/lists/:id/insights (AWTD-1329)', () => {
  it('answers a member with the last 30 days by default', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    const { insights } = await res.json()
    expect(insights.window).toMatchObject({ days: 30, timeZone: 'UTC' })
    expect(insights.series).toHaveLength(30)
    expect(insights.totals.created).toBe(1)
    expect(insights.contributors[0]).toMatchObject({ userId: 'member-1', created: 1 })
    expect(insights.lanes).toBeNull()
  })

  it('answers 404 to someone who cannot see the list, as for a list that does not exist', async () => {
    prisma8.answer('TaskList.first', { ...LIST, listMembers: [] })
    expect((await get()).status).toBe(404)
    prisma8.answer('TaskList.first', null)
    expect((await get()).status).toBe(404)
    expect(prisma8.calls('Task.all')).toEqual([])
  })

  it('accepts only the windows the clients offer, and real time zones', async () => {
    expect((await get('?days=7')).status).toBe(200)
    expect((await get('?days=90')).status).toBe(200)
    expect((await get('?days=365')).status).toBe(400)
    expect((await get('?days=abc')).status).toBe(400)
    expect((await get('?tz=America/Los_Angeles')).status).toBe(200)
    expect((await get('?tz=Mars/Olympus')).status).toBe(400)
  })

  it('gives a board its lanes in column order, Inbox first and Done left out', async () => {
    prisma8.answer('TaskList.first', { ...LIST, projectId: 'project-1' })
    prisma8.answer('Project.first', {
      customStates: [{ role: 'review', name: 'Review', order: 3 }],
    })
    const { insights } = await (await get()).json()
    expect(insights.lanes.map((lane: { role: string }) => lane.role)).toEqual([
      'waiting', 'inbox', 'ready', 'doing', 'review',
    ])
  })

  it('does not query history for an empty list', async () => {
    prisma8.answer('Task.all', [])
    const res = await get()
    expect(res.status).toBe(200)
    expect(prisma8.calls('TaskEvent.all')).toEqual([])
    expect(prisma8.calls('Comment.all')).toEqual([])
  })

  it('caches the answer per list, window, zone and viewer day for five minutes (AWTD-1358)', async () => {
    const res = await get('?days=7&tz=America/Los_Angeles')
    expect(res.status).toBe(200)
    expect(RedisCache.getOrSet).toHaveBeenCalledWith(
      expect.stringMatching(/^insights:list:list-1:7:America\/Los_Angeles:\d{4}-\d{2}-\d{2}$/),
      expect.any(Function),
      300,
    )
  })

  it('checks access before the cache, so a cached answer never reaches someone who cannot see the list', async () => {
    prisma8.answer('TaskList.first', { ...LIST, listMembers: [] })
    const res = await get()
    expect(res.status).toBe(404)
    expect(RedisCache.getOrSet).not.toHaveBeenCalled()
  })
})

describe('GET /api/v1/lists/:id/insights — cost bounds (AWTD-1367)', () => {
  /** The kinds of event the history query asks for: any of these. */
  const eventBranches = () =>
    (prisma8.calls('TaskEvent.all')[0].where[1] as { or: Array<{ createdAt?: { gte: Date }; kind?: { in: string[] } }> }).or

  it('asks only for tasks the window can say something about, not the whole list', async () => {
    await get('?days=7')

    const [inList, inWindow] = prisma8.calls('Task.all')[0].where as [unknown, { or: unknown[] }]
    expect(inList).toEqual({ lists: { some: { id: 'list-1' } } })

    // The same instant the events and comments queries use, so one window bounds all three.
    const since = eventBranches()[0].createdAt?.gte
    expect(since).toBeInstanceOf(Date)

    // Five ways a task is in scope. Each is load-bearing: computeListInsights filters
    // events and comments by `taskIds.has(...)`, so a task dropped here silently drops
    // its edit and comment credits as well as its own counts, and a lane stay that ends
    // in the window needs the move that opened it however old that move is.
    expect(inWindow.or).toEqual(
      expect.arrayContaining([
        { createdAt: { gte: since } },
        { completedAt: { gte: since } },
        { events: { some: { createdAt: { gte: since } } } },
        { events: { some: { kind: { in: ['status_changed', 'unblocked'] } } } },
        { comments: { some: { createdAt: { gte: since } } } },
      ]),
    )
    expect(inWindow.or).toHaveLength(5)
  })

  it('keeps timing lane stays recorded before LANE_HISTORY_START', async () => {
    // Production has 14 `unblocked` events from 2026-10-11 and `status_changed` events
    // from 2026-10-20, all older than LANE_HISTORY_START (2026-10-23). Bounding the lane
    // branch by that constant would stop timing real stays, so it stays unbounded in time
    // and bounded by kind instead.
    await get('?days=7')
    const laneBranch = eventBranches().find(
      branch => branch.kind?.in.includes('status_changed') && branch.kind.in.includes('unblocked'),
    )
    expect(laneBranch).toEqual({ kind: { in: ['status_changed', 'unblocked'] } })
  })

  it('rate-limits one user looping windows, zones or lists past the cache', async () => {
    checkInsightsRate.mockResolvedValue({
      allowed: false, remaining: 0, resetTime: Date.now() + 42_000, total: 30,
    })

    const res = await get()

    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('42')
    expect(res.headers.get('X-RateLimit-Limit')).toBe('30')
    // The limit is per user, not per IP: the cost is the computation, and a shared
    // office IP must not share one budget.
    expect(checkInsightsRate).toHaveBeenCalledWith('insights:member-1')
    // Refused before any database work, which is the whole point.
    expect(prisma8.calls('TaskList.first')).toEqual([])
    expect(prisma8.calls('Task.all')).toEqual([])
  })

  it('lets normal use through and says what is left of the budget', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('29')
  })
})
