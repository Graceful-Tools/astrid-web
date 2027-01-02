/**
 * ADEV-1433: a notification says who caused it. GET /api/v1/notifications stores `actorId` with no
 * relation, so the route looks the names up and sends `actor: { id, name }`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    notification: { findMany: vi.fn() },
    user: { findMany: vi.fn(), findUnique: vi.fn(async () => null) },
  },
}))
vi.mock('@/lib/unread-notifications', () => ({ countUnreadNotifications: async () => 0 }))
vi.mock('@/lib/api-auth-middleware', async () => ({
  ...(await vi.importActual<typeof import('@/lib/api-auth-middleware')>('@/lib/api-auth-middleware')),
  authenticateAPI: vi.fn(),
}))
// Names a personal agent by the lists it is seen through; the real rule has its own tests (ADEV-1414).
vi.mock('@/lib/custom-agents/agent-names', () => ({
  nameTaskAgents: vi.fn(async (tasks: Array<{ lists: Array<{ id: string }>; creator?: { id: string; name: string } }>) =>
    tasks.map(task => (task.creator?.id === 'jons-claude' && task.lists.some(l => l.id === 'two-jons')
      ? { ...task, creator: { ...task.creator, name: "Jon Paris's Claude" } }
      : task))),
}))

import { GET } from '@/app/api/v1/notifications/route'
import { authenticateAPI } from '@/lib/api-auth-middleware'
import { prisma } from '@/lib/prisma'

const findNotifications = vi.mocked(prisma.notification.findMany)
const findUsers = vi.mocked(prisma.user.findMany)

const row = (id: string, actorId: string | null, listId = 'plain') => ({
  id, userId: 'u1', kind: 'commented', taskId: 't1', commentId: null, actorId, readAt: null, createdAt: new Date(),
  task: { id: 't1', identifier: 'ADEV-1', title: 'Ship it', completed: false, lists: [{ id: listId }] },
})

const get = async () => {
  const response = await GET(new NextRequest('http://localhost/api/v1/notifications'))
  expect(response.status).toBe(200)
  return response.json()
}

describe('GET /api/v1/notifications says who (ADEV-1433)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(authenticateAPI).mockResolvedValue({
      userId: 'u1', source: 'session', scopes: ['*'], isAIAgent: false,
      user: { id: 'u1', email: 'u1@example.com', name: 'U One', isAIAgent: false },
    } as never)
    findUsers.mockResolvedValue([
      { id: 'jon', name: 'Jon Paris', email: 'jon@example.com', isAIAgent: false },
      { id: 'claude', name: 'Claude Agent', email: 'claude@example.com', isAIAgent: true },
      { id: 'bond', name: 'Secret Agent', email: 'bond@example.com', isAIAgent: false },
      { id: 'jons-claude', name: "Jon's Claude", email: 'x.oc@example.com', isAIAgent: true },
      { id: 'nameless', name: null, email: 'nameless@example.com', isAIAgent: false },
    ] as never)
  })

  it('names people as they are and a shared agent by its spoken name, in one query', async () => {
    findNotifications.mockResolvedValue([row('1', 'jon'), row('2', 'claude'), row('3', 'jon'), row('4', 'bond')] as never)
    const { notifications } = await get()
    expect(notifications.map((n: { actor: unknown }) => n.actor)).toEqual([
      { id: 'jon', name: 'Jon Paris' },
      { id: 'claude', name: 'Claude' },
      { id: 'jon', name: 'Jon Paris' },
      { id: 'bond', name: 'Secret Agent' },
    ])
    expect(findUsers).toHaveBeenCalledTimes(1)
    expect(findUsers.mock.calls[0][0]?.where).toEqual({ id: { in: ['jon', 'claude', 'bond'] } })
  })

  it('names a personal agent as the people on that task know it', async () => {
    findNotifications.mockResolvedValue([row('1', 'jons-claude', 'two-jons'), row('2', 'jons-claude')] as never)
    const { notifications } = await get()
    expect(notifications.map((n: { actor: { name: string } }) => n.actor.name)).toEqual(["Jon Paris's Claude", "Jon's Claude"])
  })

  it('sends null when the account is gone, has no name, or nobody caused it', async () => {
    findNotifications.mockResolvedValue([row('1', 'deleted'), row('2', 'nameless'), row('3', null)] as never)
    const { notifications } = await get()
    expect(notifications.map((n: { actor: unknown }) => n.actor)).toEqual([null, null, null])
  })

  it('sends no email and no list ids, and keeps the fields clients already read', async () => {
    findNotifications.mockResolvedValue([row('1', 'jon')] as never)
    const body = await get()
    expect(JSON.stringify(body)).not.toContain('@example.com')
    expect(body.notifications[0]).toMatchObject({ id: '1', kind: 'commented', actorId: 'jon' })
    expect(body.notifications[0].task).toEqual({ id: 't1', identifier: 'ADEV-1', title: 'Ship it', completed: false })
  })

  it('looks nobody up when no row has an actor', async () => {
    findNotifications.mockResolvedValue([row('1', null)] as never)
    await get()
    expect(findUsers).not.toHaveBeenCalled()
  })
})
