/**
 * ADEV-941: the handoff route passes the whole client (platform AND build) to the service, so the
 * half's TASK_CREATED event keeps its version.
 */
import { describe, it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'

const handoffTask = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api-auth-wrapper', () => ({
  withAuth: (_opts: unknown, handler: (...args: any[]) => unknown) => (req: NextRequest, ctx: unknown) =>
    handler(req, { userId: 'u1', isAIAgent: false, source: 'session' }, ctx),
}))
vi.mock('@/lib/api-auth-middleware', () => ({ requireTaskAccess: vi.fn(async () => {}) }))
vi.mock('@/lib/task-identifier', () => ({ resolveTaskIdOrIdentifier: vi.fn(async (id: string) => id) }))
vi.mock('@/lib/ai-agent-author', () => ({
  validateMcpAgentSelection: () => null,
  resolveAgentAuthor: vi.fn(async () => ({ ok: true, authorId: 'u1' })),
}))
vi.mock('@/services/task-handoff.service', () => ({ handoffTask }))

describe('POST /api/v1/tasks/:id/handoff (ADEV-941)', () => {
  it('threads the request client into the service', async () => {
    handoffTask.mockResolvedValue({ ok: false, status: 400, error: 'stop here' })
    const { POST } = await import('@/app/api/v1/tasks/[id]/handoff/route')
    const req = new NextRequest('http://localhost/api/v1/tasks/t1/handoff', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-app-version': '263', 'user-agent': 'Astrid App/263 CFNetwork/1' },
      body: JSON.stringify({ targetListId: 'l', title: 'x' }),
    })

    await POST(req, { params: Promise.resolve({ id: 't1' }) } as never)

    expect(handoffTask).toHaveBeenCalledWith(
      expect.objectContaining({ analyticsClient: expect.objectContaining({ appVersion: '263' }) }),
    )
  })
})
