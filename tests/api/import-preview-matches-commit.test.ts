import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { POST } from '@/app/api/v1/import/tasks/route'
import { mockPrisma } from '../setup'
import { resetRouteHarness, signIn, callRoute } from '../utils/route-harness'
import { createTaskWithSideEffects } from '@/services/task.service'

vi.mock('@/lib/api-auth-middleware', async () => (await import('../utils/route-harness')).authMiddlewareMock())
vi.mock('@/services/task.service', () => ({ createTaskWithSideEffects: vi.fn() }))

const path = '/api/v1/import/tasks'
const post = (content: string, dryRun = true) =>
  callRoute(POST, { path, method: 'POST', body: { format: 'csv', content, dryRun } })

const analytics = mockPrisma as unknown as { analyticsEvent?: { create: ReturnType<typeof vi.fn> } }

describe('ADEV-1733: what the Import screen shows is what an import does', () => {
  beforeEach(() => {
    resetRouteHarness()
    signIn({ userId: 'user-1', scopes: ['tasks:write', 'lists:write'] })
    vi.mocked(createTaskWithSideEffects).mockReset()
    vi.mocked(createTaskWithSideEffects).mockResolvedValue({ ok: true, task: {} as never, idempotent: false })
    mockPrisma.taskList.create.mockReset()
    mockPrisma.taskList.create.mockResolvedValue({ id: 'new-list' } as never)
    mockPrisma.taskList.findMany.mockResolvedValue([
      { id: 'home', name: 'Home', owner: { id: 'user-1', email: 'me@x.com', name: 'Me' }, listMembers: [] },
    ] as never)
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'user-1', email: 'me@x.com', name: 'Me' } as never)
    mockPrisma.task.findMany.mockResolvedValue([])
    analytics.analyticsEvent = { create: vi.fn().mockResolvedValue({}) }
  })

  afterEach(() => {
    delete analytics.analyticsEvent
  })

  it('a date with no time becomes an all-day task, and a time stays a time', async () => {
    await post('title,due\nDay,2027-01-05\nMoment,2027-01-05T15:30:00Z\nNever,', false)
    const inputs = vi.mocked(createTaskWithSideEffects).mock.calls.map(c => c[0].input)
    expect(inputs.map(i => i.isAllDay)).toEqual([true, false, false])
    expect(inputs.map(i => i.dueDateTime)).toEqual(['2027-01-05T00:00:00.000Z', '2027-01-05T15:30:00.000Z', null])
  })

  it('a row that repeats an earlier one is not promised twice', async () => {
    const { body } = await post('title\nBuy milk\nBuy milk\nBuy eggs')
    expect(body).toMatchObject({ total: 3, toCreate: 2, alreadyImported: 0 })
    expect(body.warnings).toEqual(['Row 2: the same as an earlier row, so it is imported once.'])
  })

  it('a list needed only by tasks already imported is not created again', async () => {
    mockPrisma.task.findMany.mockImplementation((async ({ where }: any) =>
      where.clientRequestId.in.slice(0, 1).map((clientRequestId: string) => ({ clientRequestId }))) as never)
    const csv = 'title,lists\nOld,Renamed since\nNew,Home'
    expect((await post(csv)).body).toMatchObject({ toCreate: 1, alreadyImported: 1, listsToCreate: [] })
    await post(csv, false)
    expect(mockPrisma.taskList.create).not.toHaveBeenCalled()
  })

  it('records a finished import with counts and no titles, and nothing for a preview', async () => {
    const { create } = analytics.analyticsEvent!
    await post('title\nSecret plan')
    expect(create).not.toHaveBeenCalled()
    await post('title\nSecret plan', false)
    expect(create).toHaveBeenCalledTimes(1)
    const { data } = create.mock.calls[0][0]
    expect(data).toMatchObject({
      userId: 'user-1',
      eventType: 'tasks_imported',
      metadata: { format: 'csv', total: 1, created: 1, failed: 0 },
    })
    expect(JSON.stringify(data)).not.toContain('Secret')
  })
})
