import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAgentIdentity } from '@/lib/ai/agent-config'
import { agentEmail } from '@/lib/brand/agent-emails'
import { BRAND } from '@/lib/brand/config'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1653: a list made by a copy, an import or an email, and an agent turned off, showed up only
 * once the five-minute list cache ran out. Each case reads the lists first, so the cache is warm,
 * makes the change, and reads them again. Real rows; sign-in, the live stream and Redis (a Map
 * here) are replaced.
 */
const caller = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: caller.userId, source: 'oauth', scopes: ['*'], isAIAgent: false,
    user: { id: caller.userId, email: 'caller@example.test', name: 'Caller', isAIAgent: false },
  })),
}))
vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => ({ user: { id: caller.userId, email: 'caller@example.test', name: 'Caller' } })),
}))
const broadcasts = vi.hoisted(() => [] as Array<{ userIds: string[]; event: { type: string; data: any } }>)
vi.mock('@/lib/sse-utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/sse-utils')>()),
  broadcastToUsers: vi.fn(async (userIds: string[], event: { type: string; data: any }) => {
    broadcasts.push({ userIds: [...userIds], event })
  }),
}))

const prefix = runPrefix('newlists')
const cache = new Map<string, string>()
let prisma: PrismaClient
let count = 0

const person = (name: string) =>
  prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}-${++count}@example.test`, name }) })

const request = (path: string, method = 'GET', body?: object) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
  })

/** What this person's app is told their lists are, through the cached read. */
async function listsOf(userId: string): Promise<Array<Record<string, any>>> {
  caller.userId = userId
  const { GET } = await import('@/app/api/v1/lists/route')
  const res = (await GET(request('/api/v1/lists'), undefined as never)) as Response
  expect(res.status).toBe(200)
  return (await res.json()).lists
}
const namesOf = async (userId: string) => (await listsOf(userId)).map(list => list.name)

/** Everyone who heard an event of this type about this list. */
const heard = (type: string, listId: string) =>
  broadcasts
    .filter(({ event }) => event.type === type && (event.data.listId ?? event.data.id) === listId)
    .flatMap(({ userIds }) => userIds)
    .sort()

beforeAll(async () => {
  prisma = await connectAppPrisma()
  const { RedisCache } = await import('@/lib/redis')
  vi.spyOn(RedisCache, 'get').mockImplementation((async (key: string) => {
    const hit = cache.get(key)
    return hit === undefined ? null : JSON.parse(hit)
  }) as never)
  vi.spyOn(RedisCache, 'set').mockImplementation(async (key, value) => void cache.set(key, JSON.stringify(value)))
  vi.spyOn(RedisCache, 'del').mockImplementation(async key => void cache.delete(key))
  vi.spyOn(RedisCache, 'delPattern').mockImplementation(async pattern => {
    for (const key of [...cache.keys()]) if (key.startsWith(pattern.replace(/\*$/, ''))) cache.delete(key)
  })
}, 60_000)

beforeEach(() => {
  cache.clear()
  broadcasts.length = 0
})

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('a new list is in the next read of everybody on it (ADEV-1653)', () => {
  it('the read really is cached, so these cases prove something', async () => {
    const ada = await person('ada')
    await listsOf(ada.id)
    await prisma.taskList.create({ data: buildListCreate(ada.id, { name: 'Unannounced' }) })
    expect(await namesOf(ada.id)).not.toContain('Unannounced')
  })

  it.each([true, false])('when a list is copied (with tasks: %s)', async includeTasks => {
    const ada = await person('ada')
    const source = await prisma.taskList.create({
      data: buildListCreate(ada.id, { name: 'Source', tasks: { create: { title: `${prefix} t`, creatorId: ada.id } } }),
    })
    expect(await namesOf(ada.id)).toEqual(['Source'])

    const { copyListWithTasks } = await import('@/lib/copy-utils')
    expect(await copyListWithTasks(source.id, { newOwnerId: ada.id, includeTasks, newName: 'Copied' })).toMatchObject({ success: true })

    expect(await namesOf(ada.id)).toContain('Copied')
  })

  it('when an import creates it', async () => {
    const ada = await person('ada')
    expect(await namesOf(ada.id)).toEqual([])

    const { commitImport } = await import('@/services/task-import')
    expect(await commitImport(ada.id, 'csv', `title,lists\n${prefix} one,Home`)).toMatchObject({ ok: true })

    expect(await namesOf(ada.id)).toEqual(['Home'])
  })

  it('when an email to a group creates it, for every recipient', async () => {
    const [ada, ben, cat] = [await person('ada'), await person('ben'), await person('cat')]
    for (const { id } of [ada, ben, cat]) expect(await namesOf(id)).toEqual([])

    const { emailToTaskService } = await import('@/lib/email-to-task-service')
    const result = await emailToTaskService.processEmail({
      senderAuth: { spf: 'pass', dkim: 'pass' },
      from: ada.email, to: [ben.email, cat.email], cc: [BRAND.inboundTaskEmail], bcc: [],
      subject: `${prefix} picnic`, body: 'Bring food',
    })

    const listId = result!.list!.id
    for (const { id } of [ada, ben, cat]) expect((await listsOf(id)).map(list => list.id)).toEqual([listId])
    expect(heard('list_created', listId)).toEqual([ben.id, cat.id].sort())
  })

  it('when the default saved filters are restored', async () => {
    const ada = await person('ada')
    expect(await namesOf(ada.id)).toEqual([])
    const { POST } = await import('@/app/api/lists/restore-defaults/route')
    expect((await POST(request('/api/lists/restore-defaults', 'POST'))).status).toBe(200)
    expect(await namesOf(ada.id)).toHaveLength(3)
  })
})

describe('an agent that is turned off leaves the lists (ADEV-1653)', () => {
  const turnOff = async (userId: string, agent: string) => {
    caller.userId = userId
    const { PUT } = await import('@/app/api/v1/users/me/agent-modes/route')
    return (await PUT(request('/api/v1/users/me/agent-modes', 'PUT', { agent, mode: 'off' }), undefined as never)) as Response
  }
  const agentRow = (mailbox: string) => {
    const email = agentEmail(mailbox)
    // Other suites and the e2e job read this row's name, so it is the real one (ADEV-309).
    const { displayName: name, agentType: aiAgentType } = getAgentIdentity(email)!
    return prisma.user.upsert({
      where: { email },
      update: { name, isAIAgent: true },
      create: { email, name, isAIAgent: true, aiAgentType },
    })
  }
  const makeList = (ownerId: string, memberIds: string[], defaultAssigneeId: string) =>
    prisma.taskList.create({
      data: buildListCreate(ownerId, {
        name: 'Shared', defaultAssigneeId,
        listMembers: { create: memberIds.map(userId => ({ userId, role: 'member' })) },
      }),
    })
  const memberIds = (list: Record<string, any>) => list.listMembers.map((m: { userId: string }) => m.userId)

  it('for everybody on them, and stops being their default assignee', async () => {
    const [ada, ben, claude] = [await person('ada'), await person('ben'), await agentRow('claude')]
    const list = await makeList(ada.id, [ben.id, claude.id], claude.id)
    for (const { id } of [ada, ben]) expect(memberIds((await listsOf(id))[0])).toContain(claude.id)
    broadcasts.length = 0

    expect((await turnOff(ada.id, 'claude')).status).toBe(200)

    for (const { id } of [ada, ben]) {
      const [seen] = await listsOf(id)
      expect(memberIds(seen)).toEqual([ben.id])
      expect(seen.defaultAssigneeId).toBe('unassigned')
    }
    expect(heard('list_member_removed', list.id)).toEqual(expect.arrayContaining([ada.id, ben.id]))
  })

  it('on the lists of the person who turned it off only', async () => {
    const [ada, ben, claude] = [await person('ada'), await person('ben'), await agentRow('claude')]
    const bens = await makeList(ben.id, [ada.id, claude.id], claude.id)
    expect((await turnOff(ada.id, 'claude')).status).toBe(200)
    expect(await prisma.taskList.findUniqueOrThrow({ where: { id: bens.id }, include: { listMembers: true } })).toMatchObject({
      defaultAssigneeId: claude.id,
      listMembers: expect.arrayContaining([expect.objectContaining({ userId: claude.id })]),
    })
  })

  it('under both of its names, for Codex', async () => {
    const [ada, codex, openai] = [await person('ada'), await agentRow('codex'), await agentRow('openai')]
    const list = await makeList(ada.id, [codex.id, openai.id], codex.id)
    expect((await turnOff(ada.id, 'codex')).status).toBe(200)
    expect(await prisma.listMember.count({ where: { listId: list.id } })).toBe(0)
  })
})
