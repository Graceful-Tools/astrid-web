/**
 * GET /api/v1/fleet/stats (ADEV-451): who may read it and what it replays from the event trail.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const listFindUnique = vi.hoisted(() => vi.fn())
const sampleFindMany = vi.hoisted(() => vi.fn())
const taskFindMany = vi.hoisted(() => vi.fn())
const userFindMany = vi.hoisted(() => vi.fn())

vi.mock('@/lib/prisma', () => ({
  prisma: {
    taskList: { findUnique: listFindUnique },
    fleetSample: { findMany: sampleFindMany },
    task: { findMany: taskFindMany },
    user: { findMany: userFindMany },
  },
}))
vi.mock('@/lib/api-auth-wrapper', () => ({
  withAuth: (_opts: unknown, handler: (...args: unknown[]) => unknown) =>
    (req: NextRequest, ctx: unknown) =>
      handler(req, { userId: 'member-1', scopes: ['lists:read'], source: 'oauth' }, ctx),
}))

import { GET } from '@/app/api/v1/fleet/stats/route'

const get = (query: string) => GET(new NextRequest(`http://localhost/api/v1/fleet/stats${query}`) as never, {} as never)

const LIST = { id: 'list-1', ownerId: 'owner-1', privacy: 'PRIVATE', projectId: null, listMembers: [{ userId: 'member-1', role: 'member' }], project: null }

beforeEach(() => {
  vi.clearAllMocks()
  listFindUnique.mockResolvedValue(LIST)
  sampleFindMany.mockResolvedValue([])
  taskFindMany.mockResolvedValue([])
  userFindMany.mockResolvedValue([])
})

describe('GET /api/v1/fleet/stats (ADEV-451)', () => {
  it('requires a listId', async () => {
    expect((await get('')).status).toBe(400)
  })

  it('answers a stranger exactly like a missing list', async () => {
    listFindUnique.mockResolvedValue({ ...LIST, listMembers: [] })
    expect((await get('?listId=list-1')).status).toBe(404)
  })

  it('reports 7 and 30 day windows from the sampled and replayed history', async () => {
    const recent = (seconds: number) => new Date(Date.now() - 3_600_000 + seconds * 1000)
    sampleFindMany.mockResolvedValue([
      { sampledAt: recent(0), readyUnassigned: 1, readyByAssignee: {}, doingLeased: 0, doingOther: 0 },
    ])
    taskFindMany.mockResolvedValue([{
      id: 't1',
      createdAt: recent(-100),
      events: [
        { taskId: 't1', kind: 'status_changed', from: null, to: 'ready', actorId: null, createdAt: recent(0) },
        { taskId: 't1', kind: 'status_changed', from: 'ready', to: 'doing', actorId: null, createdAt: recent(120) },
        { taskId: 't1', kind: 'assigned', from: null, to: 'claude', actorId: null, createdAt: recent(121) },
        { taskId: 't1', kind: 'completed', from: false, to: true, actorId: 'claude', createdAt: recent(720) },
      ],
    }])
    userFindMany.mockResolvedValue([{ id: 'claude', name: 'Claude Agent' }])

    const res = await get('?listId=list-1')
    expect(res.status).toBe(200)
    const { fleet } = await res.json()
    expect(fleet.windows.map((w: { days: number }) => w.days)).toEqual([7, 30])
    expect(fleet.windows[0]).toMatchObject({
      samples: 1,
      readyWithNoLiveClaimShare: 1,
      claims: 1,
      timeToClaimSeconds: { median: 120, p90: 120 },
      timeInDoingSeconds: { median: 600, p90: 600 },
      completedByWorker: [{ workerId: 'claude', completed: 1 }],
    })
    expect(fleet.workers).toEqual({ claude: 'Claude Agent' })
  })
})
