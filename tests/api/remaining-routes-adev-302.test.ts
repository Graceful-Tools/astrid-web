/**
 * Route tests for the last routes the ADEV-293 allowlist held (ADEV-302):
 * /api/coding-workflow/status/[taskId] and /api/v1/contacts/recommended.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { mockPrisma } from '../setup'
import { resetRouteHarness, signIn, callRoute, ensurePrismaModels } from '../utils/route-harness'
import { requireScopes, ForbiddenError } from '@/lib/api-auth-middleware'

vi.mock('@/lib/api-auth-middleware', async () => (await import('../utils/route-harness')).authMiddlewareMock())

const session = vi.hoisted(() => ({ getUnifiedSession: vi.fn() }))
vi.mock('@/lib/session-utils', () => ({ getUnifiedSession: session.getUnifiedSession }))

import { GET as workflowStatus } from '@/app/api/coding-workflow/status/[taskId]/route'
import { GET as recommended } from '@/app/api/v1/contacts/recommended/route'

beforeEach(() => {
  resetRouteHarness()
  session.getUnifiedSession.mockReset()
  ensurePrismaModels({ addressBookContact: ['findMany'] })
})

describe('GET /api/coding-workflow/status/[taskId] (ADEV-302)', () => {
  const call = () =>
    workflowStatus(new NextRequest('http://localhost/api/coding-workflow/status/task-1'), {
      params: Promise.resolve({ taskId: 'task-1' }),
    } as never)

  const workflow = (status: string, creatorId = 'owner-1') => ({
    id: 'wf-1',
    taskId: 'task-1',
    status,
    aiService: 'claude',
    metadata: null,
    task: { id: 'task-1', creatorId, assigneeId: null, lists: [] },
  })

  it('401 without a session', async () => {
    session.getUnifiedSession.mockResolvedValue(null)
    expect((await call()).status).toBe(401)
  })

  it('404 when the task has no workflow', async () => {
    session.getUnifiedSession.mockResolvedValue({ user: { id: 'owner-1' } })
    mockPrisma.codingTaskWorkflow.findUnique.mockResolvedValue(null)
    expect((await call()).status).toBe(404)
  })

  it('403 for a user with no access to the task', async () => {
    session.getUnifiedSession.mockResolvedValue({ user: { id: 'stranger' } })
    mockPrisma.codingTaskWorkflow.findUnique.mockResolvedValue(workflow('PLANNING') as never)
    expect((await call()).status).toBe(403)
  })

  it('returns progress and flags for the task creator', async () => {
    session.getUnifiedSession.mockResolvedValue({ user: { id: 'owner-1' } })
    mockPrisma.codingTaskWorkflow.findUnique.mockResolvedValue(workflow('AWAITING_APPROVAL') as never)
    const res = await call()
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.progress).toBe(40)
    expect(body.canApprove).toBe(true)
    expect(body.canMerge).toBe(false)
    expect(body.statusText).toBe('awaiting approval')
  })

  it('500 when the lookup throws', async () => {
    session.getUnifiedSession.mockResolvedValue({ user: { id: 'owner-1' } })
    mockPrisma.codingTaskWorkflow.findUnique.mockRejectedValue(new Error('db down'))
    expect((await call()).status).toBe(500)
  })
})

describe('GET /api/v1/contacts/recommended (ADEV-302)', () => {
  const get = (query = '') => callRoute(recommended as never, { path: `/api/v1/contacts/recommended${query}` })

  it('401 when signed out', async () => {
    expect((await get()).status).toBe(401)
  })

  it('403 without the contacts:read scope', async () => {
    signIn({ scopes: [] })
    vi.mocked(requireScopes).mockImplementation(() => {
      throw new ForbiddenError()
    })
    expect((await get()).status).toBe(403)
  })

  it('404 when the user row is gone', async () => {
    signIn({ scopes: ['contacts:read'] })
    mockPrisma.user.findUnique.mockResolvedValue(null)
    expect((await get()).status).toBe(404)
  })

  it('returns an empty list when no contacts were uploaded', async () => {
    signIn({ scopes: ['contacts:read'] })
    mockPrisma.user.findUnique.mockResolvedValue({ email: 'me@example.com' } as never)
    ;(mockPrisma as any).addressBookContact.findMany.mockResolvedValue([])
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(body.recommended).toEqual([])
  })

  it('puts mutual contacts first', async () => {
    signIn({ userId: 'me', scopes: ['contacts:read'] })
    mockPrisma.user.findUnique.mockResolvedValue({ email: 'Me@example.com' } as never)
    const abc = (mockPrisma as any).addressBookContact.findMany
    abc.mockResolvedValueOnce([
      { email: 'a@example.com', name: null },
      { email: 'b@example.com', name: null },
    ])
    mockPrisma.user.findMany.mockResolvedValue([
      { id: 'ua', email: 'a@example.com', name: 'Alice', image: null },
      { id: 'ub', email: 'b@example.com', name: 'Bob', image: null },
    ] as never)
    abc.mockResolvedValueOnce([{ userId: 'ub' }])
    const { status, body } = await get('?limit=5')
    expect(status).toBe(200)
    expect(body.recommended.map((r: { id: string }) => r.id)).toEqual(['ub', 'ua'])
    expect(body.stats).toEqual({ mutual: 1, nonMutual: 1, total: 2 })
    expect(abc.mock.calls[1][0].where.email).toBe('me@example.com')
  })
})
