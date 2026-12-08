/**
 * ADEV-448 — a claim carries a worker id, so two devices on one agent mailbox
 * cannot both hold a task. Without a worker id on the request and none stored,
 * behaviour is exactly what it was.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { BRAND } from '@/lib/brand/config'

vi.mock('@/lib/api-auth-middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api-auth-middleware')>('@/lib/api-auth-middleware')
  return { ...actual, authenticateAPI: vi.fn(), requireScopes: vi.fn() }
})

vi.mock('@/lib/prisma', () => ({
  prisma: {
    task: { findFirst: vi.fn(), findUnique: vi.fn(), updateManyAndReturn: vi.fn() },
    user: { findUnique: vi.fn() },
    taskList: { findUnique: vi.fn().mockResolvedValue(null) },
  },
}))

vi.mock('@/services/assignee-authorization', () => ({ authorizeAssigneeChange: vi.fn() }))
vi.mock('@/services/agent-claim-origin.service', () => ({ postClaimOriginComment: vi.fn() }))

import { POST } from '@/app/api/v1/tasks/[id]/claim/route'
import { authenticateAPI, requireScopes } from '@/lib/api-auth-middleware'
import { prisma } from '@/lib/prisma'
import { claimWorkerAllows, parseAgentTaskClaimRequest } from '@/lib/agent-task-claim'
import { postClaimOriginComment } from '@/services/agent-claim-origin.service'

const TASK_ID = '11111111-1111-4111-8111-111111111111'
const params = Promise.resolve({ id: TASK_ID })
const MAC = 'ios-mac/claude-code/1'
const CLOUD = 'cloud/claude/slot-2/12345'

const base = {
  id: TASK_ID, statusRole: 'ready', completed: false, assigneeId: null, assigneeIds: [] as string[],
  updatedAt: new Date('2026-11-15T10:00:00.000Z'), claimLeaseExpiresAt: null, claimHolderId: null, claimWorkerId: null,
}
const heldBy = (claimWorkerId: string | null) => ({
  ...base, statusRole: 'doing', assigneeId: 'claude-1', assigneeIds: ['claude-1'],
  claimLeaseExpiresAt: new Date('2026-11-16T00:05:00.000Z'), claimHolderId: 'claude-1', claimWorkerId,
})

function request(body: unknown) {
  return new NextRequest(`http://localhost/api/v1/tasks/${TASK_ID}/claim`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
}

describe('claim worker ids (ADEV-448)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(authenticateAPI).mockResolvedValue({
      userId: 'owner-1', source: 'oauth', scopes: ['tasks:write'], isAIAgent: false,
      user: { id: 'owner-1', email: 'owner@example.test', name: 'Owner', isAIAgent: false },
      agentUser: { id: 'claude-1', email: `claude@${BRAND.agentEmailDomain}`, name: 'Claude', isAIAgent: true },
    } as never)
    vi.mocked(requireScopes).mockReturnValue(undefined)
  })

  describe('a second worker on the mailbox', () => {
    beforeEach(() => {
      vi.mocked(prisma.task.findFirst).mockResolvedValue(heldBy(MAC) as never)
    })

    it.each(['claim', 'resume', 'heartbeat', 'release'] as const)('gets conflict on %s and writes nothing', async action => {
      const response = await POST(request({ action, workerId: CLOUD }), { params })

      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ outcome: 'conflict' })
      expect(prisma.task.updateManyAndReturn).not.toHaveBeenCalled()
    })

    it.each(['claim', 'resume', 'heartbeat', 'release'] as const)('with no worker id also gets conflict on %s', async action => {
      const response = await POST(request({ action }), { params })

      expect(response.status).toBe(409)
      expect(prisma.task.updateManyAndReturn).not.toHaveBeenCalled()
    })
  })

  describe('the same worker', () => {
    beforeEach(() => {
      vi.mocked(prisma.task.findFirst).mockResolvedValue(heldBy(MAC) as never)
    })

    it('claim answers already_yours and resume too', async () => {
      for (const action of ['claim', 'resume'] as const) {
        const response = await POST(request({ action, workerId: MAC }), { params })
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({ outcome: 'already_yours', task: { claimWorkerId: MAC } })
      }
    })

    it('heartbeat renews without rewriting the worker id, and pins the worker in the update', async () => {
      vi.mocked(prisma.task.updateManyAndReturn).mockResolvedValue([heldBy(MAC)] as never)

      const response = await POST(request({ action: 'heartbeat', workerId: MAC }), { params })

      expect(await response.json()).toMatchObject({ outcome: 'renewed' })
      const call = vi.mocked(prisma.task.updateManyAndReturn).mock.calls[0][0] as { where: unknown; data: object }
      expect(JSON.stringify(call.where)).toContain(JSON.stringify({ OR: [{ claimWorkerId: null }, { claimWorkerId: MAC }] }))
      expect(call.data).not.toHaveProperty('claimWorkerId')
    })

    it('release succeeds, pins the worker in the update and clears it', async () => {
      vi.mocked(prisma.task.updateManyAndReturn).mockResolvedValue([{ ...base, claimWorkerId: null }] as never)

      const response = await POST(request({ action: 'release', workerId: MAC }), { params })

      expect(await response.json()).toMatchObject({ outcome: 'released' })
      const call = vi.mocked(prisma.task.updateManyAndReturn).mock.calls[0][0] as { where: unknown; data: object }
      expect(JSON.stringify(call.where)).toContain(JSON.stringify({ OR: [{ claimWorkerId: null }, { claimWorkerId: MAC }] }))
      expect(call.data).toMatchObject({ statusRole: 'ready', claimWorkerId: null })
    })
  })

  it('a claim stores the worker id with the lease', async () => {
    vi.mocked(prisma.task.findFirst).mockResolvedValue(base as never)
    vi.mocked(prisma.task.updateManyAndReturn).mockResolvedValue([heldBy(MAC)] as never)

    const response = await POST(request({ action: 'claim', workerId: MAC }), { params })

    expect(await response.json()).toMatchObject({ outcome: 'claimed', task: { claimWorkerId: MAC } })
    expect(vi.mocked(prisma.task.updateManyAndReturn).mock.calls[0][0]).toMatchObject({
      data: { statusRole: 'doing', claimHolderId: 'claude-1', claimWorkerId: MAC },
    })
  })

  it('ADEV-676: a claim posts its device and session; one without a device is labelled by its worker id', async () => {
    vi.mocked(prisma.task.findFirst).mockResolvedValue(base as never)
    vi.mocked(prisma.task.updateManyAndReturn).mockResolvedValue([heldBy(MAC)] as never)
    await POST(request({ action: 'claim', workerId: MAC, device: 'Jons-MacBook-Air', session: 'pid 811' }), { params })
    expect(postClaimOriginComment).toHaveBeenCalledWith({
      taskId: TASK_ID, agentId: 'claude-1',
      origin: expect.objectContaining({ device: 'Jons-MacBook-Air', session: 'pid 811' }),
    })

    vi.mocked(postClaimOriginComment).mockClear()
    await POST(request({ action: 'claim', workerId: MAC }), { params })
    expect(postClaimOriginComment).toHaveBeenCalledWith(expect.objectContaining({
      origin: expect.objectContaining({ device: MAC }),
    }))
  })

  it('ADEV-676: a heartbeat posts nothing, and the labels never gate it', async () => {
    vi.mocked(prisma.task.findFirst).mockResolvedValue(heldBy(MAC) as never)
    vi.mocked(prisma.task.updateManyAndReturn).mockResolvedValue([heldBy(MAC)] as never)
    const response = await POST(request({ action: 'heartbeat', workerId: MAC, device: 'somewhere else' }), { params })
    expect(await response.json()).toMatchObject({ outcome: 'renewed' })
    expect(postClaimOriginComment).not.toHaveBeenCalled()
  })

  it('a heartbeat that loses the race to another worker answers conflict', async () => {
    vi.mocked(prisma.task.findFirst)
      .mockResolvedValueOnce(heldBy(null) as never)
      .mockResolvedValueOnce(heldBy(CLOUD) as never)
    vi.mocked(prisma.task.updateManyAndReturn).mockResolvedValue([] as never)

    const response = await POST(request({ action: 'heartbeat', workerId: MAC }), { params })

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ outcome: 'conflict' })
  })

  describe('requests without a worker id, none stored', () => {
    it('behave as before', async () => {
      vi.mocked(prisma.task.findFirst).mockResolvedValue(heldBy(null) as never)
      for (const action of ['claim', 'resume'] as const) {
        const response = await POST(request({ action }), { params })
        expect(await response.json()).toMatchObject({ outcome: 'already_yours' })
      }
      vi.mocked(prisma.task.updateManyAndReturn).mockResolvedValue([heldBy(null)] as never)
      expect(await (await POST(request({ action: 'heartbeat' }), { params })).json()).toMatchObject({ outcome: 'renewed' })
      vi.mocked(prisma.task.updateManyAndReturn).mockResolvedValue([{ ...base }] as never)
      expect(await (await POST(request({ action: 'release' }), { params })).json()).toMatchObject({ outcome: 'released' })
    })
  })

  describe('the request', () => {
    it('accepts a bounded opaque worker id', () => {
      expect(parseAgentTaskClaimRequest({ action: 'claim', workerId: MAC })).toMatchObject({ workerId: MAC })
      expect(parseAgentTaskClaimRequest({ action: 'claim', workerId: CLOUD })).toMatchObject({ workerId: CLOUD })
    })

    it.each([[''], ['a'.repeat(129)], ['has space'], [42]])('refuses worker id %j with 400', async workerId => {
      const response = await POST(request({ action: 'claim', workerId }), { params })
      expect(response.status).toBe(400)
    })

    it('claimWorkerAllows: open when none stored, otherwise the same worker only', () => {
      expect(claimWorkerAllows(null, undefined)).toBe(true)
      expect(claimWorkerAllows(null, MAC)).toBe(true)
      expect(claimWorkerAllows(MAC, MAC)).toBe(true)
      expect(claimWorkerAllows(MAC, CLOUD)).toBe(false)
      expect(claimWorkerAllows(MAC, undefined)).toBe(false)
    })
  })
})
