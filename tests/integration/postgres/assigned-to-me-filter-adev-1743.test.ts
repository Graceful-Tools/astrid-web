import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAgentIdentity } from '@/lib/ai/agent-config'
import { agentEmail } from '@/lib/brand/agent-emails'
import { applyVirtualListFilter } from '@/lib/virtual-list-utils'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import type { Task, TaskList } from '@/types/task'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1743: the first time somebody turns on an agent they get the "Assigned to Me" saved filter,
 * once, whichever way they did it. Real rows; sign-in and the live stream are replaced.
 */
const caller = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: caller.userId, source: 'session', scopes: ['*'], isAIAgent: false,
    user: { id: caller.userId, email: 'caller@example.test', name: 'Caller', isAIAgent: false },
  })),
}))
vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => ({ user: { id: caller.userId, email: 'caller@example.test', name: 'Caller' } })),
}))
vi.mock('@/lib/feature-flags', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/feature-flags')>()),
  isFeatureEnabled: vi.fn(async () => true),
}))
const broadcasts = vi.hoisted(() => [] as Array<{ userIds: string[]; event: { type: string; data: any } }>)
vi.mock('@/lib/sse-utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/sse-utils')>()),
  broadcastToUsers: vi.fn(async (userIds: string[], event: { type: string; data: any }) => {
    broadcasts.push({ userIds: [...userIds], event })
  }),
}))

const prefix = runPrefix('tome')
let prisma: PrismaClient
let claude: { id: string; email: string }
let count = 0

const person = () => prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${++count}@example.test`, name: 'Ada' }) })
const filtersOf = (ownerId: string) => prisma.taskList.findMany({ where: { ownerId, virtualListType: 'assigned-to-me' } })
const ROUTES = {
  'lists/restore-defaults': () => import('@/app/api/lists/restore-defaults/route'),
  'v1/lists': () => import('@/app/api/v1/lists/route'),
  'v1/lists/[id]': () => import('@/app/api/v1/lists/[id]/route'),
  'v1/lists/[id]/members': () => import('@/app/api/v1/lists/[id]/members/route'),
  'v1/projects/[id]/members': () => import('@/app/api/v1/projects/[id]/members/route'),
  'v1/users/me/agent-modes': () => import('@/app/api/v1/users/me/agent-modes/route'),
  'v1/users/me/ai-credentials': () => import('@/app/api/v1/users/me/ai-credentials/route'),
  'v1/oauth/clients': () => import('@/app/api/v1/oauth/clients/route'),
  'v1/custom-agents/register': () => import('@/app/api/v1/custom-agents/register/route'),
}
const send = async (route: keyof typeof ROUTES, userId: string, method: string, body: object, params: Record<string, string> = {}) => {
  caller.userId = userId
  const handlers = (await ROUTES[route]()) as unknown as Record<string, (...args: unknown[]) => Promise<Response>>
  const req = new NextRequest(`http://localhost/api/${route}`, {
    method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  })
  const res = await handlers[method](req, { params: Promise.resolve(params) })
  expect(res.status, await res.clone().text()).toBeLessThan(300)
  return res
}

const listOf = (ownerId: string) => prisma.taskList.create({ data: buildListCreate(ownerId, { name: 'Home' }) })
const addToList = async (userId: string) =>
  send('v1/lists/[id]/members', userId, 'POST', { email: claude.email, role: 'member' }, { id: (await listOf(userId)).id })
const restore = (userId: string) => send('lists/restore-defaults', userId, 'POST', {})

beforeAll(async () => {
  process.env.ENCRYPTION_KEY ??= 'a'.repeat(64)
  prisma = await connectAppPrisma()
  const email = agentEmail('claude')
  const { displayName: name, agentType: aiAgentType } = getAgentIdentity(email)!
  claude = await prisma.user.upsert({
    where: { email }, update: { name, isAIAgent: true }, create: { email, name, isAIAgent: true, aiAgentType },
  })
}, 60_000)
beforeEach(() => void (broadcasts.length = 0))
afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('the Assigned to Me filter (ADEV-1743)', () => {
  it.each<[string, (userId: string) => Promise<unknown>]>([
    ['adds one to a list', addToList],
    ['adds one to a project', async userId => {
      const project = await prisma.project.create({ data: { name: `${prefix} P`, color: '#3b82f6', ownerId: userId } })
      await send('v1/projects/[id]/members', userId, 'POST', { email: claude.email }, { id: project.id })
    }],
    ['makes a list with one on it', userId => send('v1/lists', userId, 'POST', { name: 'New', memberIds: [claude.id] })],
    ['turns one on in a list\'s settings', async userId => {
      await send('v1/lists/[id]', userId, 'PUT', { aiAgentsEnabled: ['claude'] }, { id: (await listOf(userId)).id })
    }],
    ['makes their own', userId => send('v1/custom-agents/register', userId, 'POST', { kind: 'claude' })],
    ['chooses who runs one', userId => send('v1/users/me/agent-modes', userId, 'PUT', { agent: 'claude', mode: 'polling' })],
    ['saves an API key for one', userId => send('v1/users/me/ai-credentials', userId, 'PUT', { serviceId: 'claude', apiKey: 'test-key' })],
    ['makes a key for one to connect with', userId => send('v1/oauth/clients', userId, 'POST', { preset: 'githubActions', agent: 'claude' })],
  ])('is given to somebody who %s', async (_how, turnOn) => {
    const ada = await person()
    await turnOn(ada.id)
    expect(await filtersOf(ada.id)).toMatchObject([{
      name: 'Assigned to Me', isVirtual: true, filterAssignee: 'current_user', filterAssignedBy: 'not_current_user',
      filterCompletion: 'default', filterDueDate: 'all', imageUrl: expect.any(String),
    }])
  })

  it('is a favourite, and is sent to their open apps as one', async () => {
    const ada = await person()
    await addToList(ada.id)
    const [filter] = await filtersOf(ada.id)
    expect(await prisma.userListFavorite.count({ where: { userId: ada.id, listId: filter.id } })).toBe(1)
    const sent = broadcasts.filter(({ event }) => event.type === 'list_created' && event.data.id === filter.id)
    expect(sent).toMatchObject([{ userIds: [ada.id], event: { data: { isFavorite: true, v1List: { isFavorite: true } } } }])
  })

  it('is not given for turning one off, for who answers Messages, for saving a list, or for adding a person', async () => {
    const [ada, ben] = [await person(), await person()]
    const list = await prisma.taskList.create({ data: buildListCreate(ada.id, { name: 'Home', aiAgentsEnabled: ['claude'] }) })
    await send('v1/users/me/agent-modes', ada.id, 'PUT', { agent: 'claude', mode: 'off' })
    await send('v1/oauth/clients', ada.id, 'POST', { preset: 'ownComputer', agent: 'claude' })
    await send('v1/lists/[id]', ada.id, 'PUT', { name: 'House', aiAgentsEnabled: ['claude'] }, { id: list.id })
    await prisma.user.update({ where: { id: ben.id }, data: { emailVerified: new Date() } })
    await send('v1/lists/[id]/members', ada.id, 'POST', { email: ben.email, role: 'member' }, { id: list.id })
    expect(await filtersOf(ada.id)).toEqual([])
  })

  it('is made once, even by two at the same moment, and never for an agent', async () => {
    const ada = await person()
    const { giveAssignedToMeFilter } = await import('@/services/assigned-to-me-filter.service')
    await Promise.all([ada.id, ada.id, ada.id, claude.id].map(giveAssignedToMeFilter))
    expect(await filtersOf(ada.id)).toHaveLength(1)
    expect(await filtersOf(claude.id)).toEqual([])
  })

  it('leaves nothing behind when its transaction fails (ADEV-1771)', async () => {
    const ada = await person()
    const { createDefaultList } = await import('@/lib/default-lists')
    const { prisma8Transaction } = await import('@/lib/prisma8-transaction')
    await expect(prisma8Transaction(async tx => {
      await createDefaultList(ada.id, 'assigned-to-me', tx)
      throw new Error('later step failed')
    })).rejects.toThrow('later step failed')
    expect(await filtersOf(ada.id)).toEqual([])
    expect(await prisma.userListFavorite.count({ where: { userId: ada.id } })).toBe(0)
  })

  it('stays deleted when they turn on another agent', async () => {
    const ada = await person()
    await addToList(ada.id)
    await prisma.taskList.deleteMany({ where: { ownerId: ada.id, virtualListType: 'assigned-to-me' } })
    await addToList(ada.id)
    expect(await filtersOf(ada.id)).toEqual([])
  })

  it('is restored with the defaults for people who use agents only', async () => {
    const [ada, ben] = [await person(), await person()]
    // Ada used agents before the filter existed.
    await prisma.taskList.create({
      data: buildListCreate(ada.id, { name: 'Old', listMembers: { create: { userId: claude.id, role: 'member' } } }),
    })
    expect(await (await restore(ada.id)).json()).toMatchObject({ count: 4 })
    expect(await (await restore(ada.id)).json()).toMatchObject({ count: 4 })
    await addToList(ada.id)
    expect(await filtersOf(ada.id)).toHaveLength(1)

    expect(await (await restore(ben.id)).json()).toMatchObject({ count: 3 })
    expect(await filtersOf(ben.id)).toEqual([])
  })

  it('shows what others gave them, and not what they gave themselves', async () => {
    const ada = await person()
    await addToList(ada.id)
    const [filter] = await filtersOf(ada.id)
    const task = (id: string, creatorId: string, assignedBy: string | null, assigneeId = ada.id) =>
      ({ id, creatorId, assigneeId, assignedBy: assignedBy && { id: assignedBy }, completed: false, lists: [] }) as unknown as Task
    const shown = applyVirtualListFilter([
      task('made by an agent', claude.id, null),
      task('handed back by an agent', ada.id, claude.id),
      task('her own', ada.id, null),
      task('given to the agent', ada.id, ada.id, claude.id),
    ], filter as unknown as TaskList, ada.id)
    expect(shown.map(({ id }) => id)).toEqual(['made by an agent', 'handed back by an agent'])
  })
})
