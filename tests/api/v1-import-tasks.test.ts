import { describe, it, expect, vi, beforeEach } from 'vitest'
import { POST } from '@/app/api/v1/import/tasks/route'
import { mockPrisma } from '../setup'
import { authMiddlewareMock, resetRouteHarness, signIn, callRoute } from '../utils/route-harness'
import { createTaskWithSideEffects } from '@/services/task.service'

vi.mock('@/lib/api-auth-middleware', async () => (await import('../utils/route-harness')).authMiddlewareMock())
vi.mock('@/services/task.service', () => ({ createTaskWithSideEffects: vi.fn() }))

const CSV = 'title,assignee,lists\nOne,ann@x.com,Home\nTwo,,Home;Work'
const path = '/api/v1/import/tasks'

describe('POST /api/v1/import/tasks (ADEV-715)', () => {
  beforeEach(() => {
    resetRouteHarness()
    vi.mocked(createTaskWithSideEffects).mockReset()
    signIn({ userId: 'user-1', scopes: ['tasks:write', 'lists:write'] })
    mockPrisma.taskList.findMany.mockResolvedValue([
      { id: 'home', name: 'Home', owner: { id: 'user-1', email: 'me@x.com', name: 'Me' }, listMembers: [] },
    ] as never)
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'user-1', email: 'me@x.com', name: 'Me' } as never)
    mockPrisma.task.findMany.mockResolvedValue([])
  })

  it('rejects an unknown format and empty content', async () => {
    expect((await callRoute(POST, { path, method: 'POST', body: { format: 'jira', content: 'x' } })).status).toBe(400)
    expect((await callRoute(POST, { path, method: 'POST', body: { format: 'csv', content: ' ' } })).status).toBe(400)
  })

  it('previews by default and writes nothing', async () => {
    const { status, body } = await callRoute(POST, { path, method: 'POST', body: { format: 'csv', content: CSV } })
    expect(status).toBe(200)
    expect(body).toMatchObject({
      dryRun: true,
      total: 2,
      toCreate: 2,
      alreadyImported: 0,
      listsToCreate: ['Work'],
      listsExisting: ['Home'],
      unmatchedAssignees: ['ann@x.com'],
    })
    expect(createTaskWithSideEffects).not.toHaveBeenCalled()
    expect(mockPrisma.taskList.create).not.toHaveBeenCalled()
  })

  it('counts rows an earlier import already brought in', async () => {
    mockPrisma.task.findMany.mockImplementation((async ({ where }: any) =>
      where.clientRequestId.in.slice(0, 1).map((clientRequestId: string) => ({ clientRequestId }))) as never)
    const { body } = await callRoute(POST, { path, method: 'POST', body: { format: 'csv', content: CSV } })
    expect(body).toMatchObject({ alreadyImported: 1, toCreate: 1 })
  })

  it('commits with dryRun:false, creating the missing list and keyed tasks', async () => {
    mockPrisma.taskList.create.mockResolvedValue({ id: 'work' } as never)
    vi.mocked(createTaskWithSideEffects).mockResolvedValue({ ok: true, task: {} as never, idempotent: false })
    const { status, body } = await callRoute(POST, { path, method: 'POST', body: { format: 'csv', content: CSV, dryRun: false } })
    expect(status).toBe(200)
    expect(body).toMatchObject({ dryRun: false, created: 2, failed: [] })
    const calls = vi.mocked(createTaskWithSideEffects).mock.calls.map(c => c[0].input)
    expect(calls[1].listIds).toEqual(['home', 'work'])
    expect(calls[0].clientRequestId).toMatch(/^import-csv-/)
    expect(calls[0].clientRequestId).not.toBe(calls[1].clientRequestId)
  })

  it('a re-run counts idempotent hits as not created', async () => {
    mockPrisma.taskList.create.mockResolvedValue({ id: 'work' } as never)
    vi.mocked(createTaskWithSideEffects).mockResolvedValue({ ok: true, task: {} as never, idempotent: true })
    const { body } = await callRoute(POST, { path, method: 'POST', body: { format: 'csv', content: CSV, dryRun: false } })
    expect(body).toMatchObject({ created: 0 })
  })
})
