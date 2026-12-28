import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1374: a person who left a list kept access through the custom agent they had put on it.
 * Every way out is run against real rows, because the leak was a row nobody removed. Where the
 * way out is a route, the route runs; only authentication is replaced.
 */
let currentUserId = ''
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: currentUserId, source: 'oauth', scopes: ['*'], isAIAgent: false,
    user: { id: currentUserId, email: 'caller@example.test', name: 'Caller', isAIAgent: false },
  })),
}))

const prefix = runPrefix('departedagents')

let prisma: PrismaClient
let removeListMember: typeof import('@/services/list-member.service').removeListMember
let leaveList: typeof import('@/lib/list-leave').leaveList
let transferListOwnership: typeof import('@/lib/list-ownership-transfer').transferListOwnership
let findLeftBehindAgents: typeof import('@/lib/custom-agents/agent-list-seats').findLeftBehindAgents
let buildAgentQueue: typeof import('@/lib/agent-queue').buildAgentQueue
let customAgentEmail: typeof import('@/lib/brand/agent-emails').customAgentEmail

/** Call a route as this person (or agent) and answer its status. */
async function call(userId: string, method: string, handler: unknown, id: string, body?: object): Promise<number> {
  currentUserId = userId
  const request = new NextRequest('http://localhost/api/v1/x', { method, ...(body ? { body: JSON.stringify(body) } : {}) })
  const run = handler as (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>
  return (await run(request, { params: Promise.resolve({ id }) })).status
}

let count = 0
const person = async (name: string) =>
  prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}-${++count}@example.test` }) })

/** As POST /api/v1/custom-agents/register writes it. */
const agentOf = async (ownerId: string) =>
  prisma.user.create({
    data: buildUserCreate({
      email: customAgentEmail(`${prefix}-bot-${++count}`),
      isAIAgent: true,
      aiAgentType: 'openclaw_worker',
      aiAgentConfig: JSON.stringify({ registeredBy: ownerId, agentName: 'bot' }),
      agentOwner: { connect: { id: ownerId } },
      agentKind: 'custom',
    }),
  })

const makeList = (ownerId: string, memberIds: string[], data: object = {}) =>
  prisma.taskList.create({
    data: {
      ownerId, name: 'Shared', color: '#2563eb', privacy: 'SHARED',
      listMembers: { create: memberIds.map(userId => ({ userId, role: 'member' })) },
      ...data,
    },
    include: { listMembers: true },
  })

const makeTask = (listId: string, creatorId: string, data: object) =>
  prisma.task.create({ data: { title: `${prefix} task`, creatorId, lists: { connect: { id: listId } }, ...data } })

const isMember = async (listId: string, userId: string) =>
  (await prisma.listMember.count({ where: { listId, userId } })) > 0

const read = (id: string) =>
  prisma.task.findUniqueOrThrow({ where: { id }, include: { comments: { orderBy: { createdAt: 'desc' } } } })

/** Ada owns the list; Ben is a member with an agent of his own; Ada's agent is on it too. */
async function sharedList(data: object = {}) {
  const [ada, ben] = [await person('ada'), await person('ben')]
  const [adaBot, benBot] = [await agentOf(ada.id), await agentOf(ben.id)]
  const list = await makeList(ada.id, [ben.id, adaBot.id, benBot.id], data)
  return { ada, ben, adaBot, benBot, list }
}

beforeAll(async () => {
  prisma = await connectAppPrisma()
  ;({ removeListMember } = await import('@/services/list-member.service'))
  ;({ leaveList } = await import('@/lib/list-leave'))
  ;({ transferListOwnership } = await import('@/lib/list-ownership-transfer'))
  ;({ buildAgentQueue } = await import('@/lib/agent-queue'))
  ;({ customAgentEmail } = await import('@/lib/brand/agent-emails'))
  ;({ findLeftBehindAgents } = await import('@/lib/custom-agents/agent-list-seats'))
}, 60_000)

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe("a person's own agent leaves a list with them (ADEV-1374)", () => {
  it('when somebody removes them, and only their agent goes', async () => {
    const { ada, ben, adaBot, benBot, list } = await sharedList()
    await makeTask(list.id, ada.id, { assigneeId: benBot.id, assigneeIds: [benBot.id], statusRole: 'ready' })
    const queue = () => buildAgentQueue({ agent: benBot.email, userId: benBot.id, listId: list.id })
    const { GET } = await import('@/app/api/v1/lists/[id]/route')
    expect((await queue()).queue).toHaveLength(1)
    expect(await call(benBot.id, 'GET', GET, list.id)).toBe(200)

    expect(await removeListMember({ list, member: { id: ben.id }, actor: { id: ada.id } })).toBe(true)

    expect(await isMember(list.id, benBot.id)).toBe(false)
    expect(await isMember(list.id, adaBot.id)).toBe(true)
    expect((await queue()).queue).toEqual([])
    expect(await call(benBot.id, 'GET', GET, list.id)).toBe(404)
  })

  it('when they leave', async () => {
    const { ben, benBot, list } = await sharedList()
    expect(await leaveList({ listId: list.id, userId: ben.id })).toEqual({ ok: true })
    expect(await isMember(list.id, benBot.id)).toBe(false)
  })

  it.each([
    ['registered before the owner column', { agentOwnerId: null, agentKind: null }],
    ['with its owner in the column alone (ADEV-1378)', { aiAgentConfig: null }],
  ])('when they leave, an agent %s', async (_which, data) => {
    const { ben, benBot, list } = await sharedList()
    await prisma.user.update({ where: { id: benBot.id }, data })
    expect(await leaveList({ listId: list.id, userId: ben.id })).toEqual({ ok: true })
    expect(await isMember(list.id, benBot.id)).toBe(false)
  })

  it('when an owner hands the list over and leaves', async () => {
    const { ada, ben, adaBot, benBot, list } = await sharedList()
    expect(await transferListOwnership({ listId: list.id, currentUserId: ada.id, newOwnerId: ben.id })).toEqual({ ok: true })
    expect(await isMember(list.id, adaBot.id)).toBe(false)
    expect(await isMember(list.id, benBot.id)).toBe(true)
  })

  it('when they delete their account, on every list', async () => {
    const { ada, ben, benBot, adaBot, list } = await sharedList()
    const other = await makeList(ada.id, [benBot.id])
    const project = await prisma.project.create({
      data: { name: 'P', color: '#2563eb', ownerId: ada.id, members: { create: { userId: benBot.id } } },
    })

    await prisma.account.create({ data: { userId: ben.id, type: 'oauth', provider: 'google', providerAccountId: ben.id } })
    const { POST } = await import('@/app/api/v1/users/me/delete/route')
    expect(await call(ben.id, 'POST', POST, '', { confirmationText: 'DELETE MY ACCOUNT' })).toBe(200)

    expect(await prisma.user.count({ where: { id: ben.id } })).toBe(0)
    expect(await isMember(list.id, benBot.id)).toBe(false)
    expect(await isMember(other.id, benBot.id)).toBe(false)
    expect(await prisma.projectMember.count({ where: { projectId: project.id, userId: benBot.id } })).toBe(0)
    expect(await isMember(list.id, adaBot.id)).toBe(true)
  })

  it('when the project that gave them the list is deleted', async () => {
    const [ada, cat] = [await person('ada'), await person('cat')]
    const catBot = await agentOf(cat.id)
    const project = await prisma.project.create({
      data: { name: 'P', color: '#2563eb', ownerId: ada.id, members: { create: { userId: cat.id } } },
    })
    const list = await makeList(ada.id, [catBot.id], { projectId: project.id })

    const { DELETE } = await import('@/app/api/v1/projects/[id]/route')
    expect(await call(ada.id, 'DELETE', DELETE, project.id)).toBe(200)

    expect(await isMember(list.id, catBot.id)).toBe(false)
  })

  it('when the list is moved out of that project', async () => {
    const [ada, cat] = [await person('ada'), await person('cat')]
    const catBot = await agentOf(cat.id)
    const project = await prisma.project.create({
      data: { name: 'P', color: '#2563eb', ownerId: ada.id, members: { create: { userId: cat.id } } },
    })
    const list = await makeList(ada.id, [catBot.id], { projectId: project.id })

    const { PUT } = await import('@/app/api/v1/lists/[id]/route')
    expect(await call(ada.id, 'PUT', PUT, list.id, { projectId: null })).toBe(200)

    expect(await isMember(list.id, catBot.id)).toBe(false)
  })
})

describe('an agent stays while its owner still has access another way (ADEV-1374)', () => {
  it('through a role in the project the list is in', async () => {
    const { ada, ben, benBot, list } = await sharedList()
    const project = await prisma.project.create({
      data: { name: 'P', color: '#2563eb', ownerId: ada.id, members: { create: { userId: ben.id } } },
    })
    await prisma.taskList.update({ where: { id: list.id }, data: { projectId: project.id } })
    await removeListMember({ list, member: { id: ben.id }, actor: { id: ada.id } })
    expect(await isMember(list.id, benBot.id)).toBe(true)
  })

  it('by owning the list', async () => {
    const { ada, adaBot, list } = await sharedList()
    await prisma.listMember.create({ data: { listId: list.id, userId: ada.id, role: 'admin' } })
    await prisma.listMember.updateMany({ where: { listId: list.id, NOT: { userId: ada.id } }, data: { role: 'admin' } })
    expect(await leaveList({ listId: list.id, userId: ada.id })).toEqual({ ok: true })
    expect(await isMember(list.id, adaBot.id)).toBe(true)
  })

  it('but reading a public list, as anyone can, is not a role', async () => {
    const { ada, ben, benBot, list } = await sharedList({ privacy: 'PUBLIC' })
    await removeListMember({ list, member: { id: ben.id }, actor: { id: ada.id } })
    expect(await isMember(list.id, benBot.id)).toBe(false)
  })
})

describe('the work the agent was holding (ADEV-1374)', () => {
  it('goes back to Ready, unassigned, with no lease and a comment that says why', async () => {
    const { ada, ben, benBot, list } = await sharedList()
    const lease = new Date(Date.now() + 600_000)
    const task = await makeTask(list.id, ada.id, {
      assigneeId: benBot.id, assigneeIds: [benBot.id], statusRole: 'doing',
      claimHolderId: benBot.id, claimLeaseExpiresAt: lease, claimHeartbeatAt: new Date(),
      claimWorkerId: 'w/1', claimDevice: 'laptop', claimStartedAt: new Date(),
    })

    await removeListMember({ list, member: { id: ben.id }, actor: { id: ada.id } })

    const after = await read(task.id)
    expect(after).toMatchObject({
      statusRole: 'ready', assigneeId: null, assigneeIds: [],
      claimHolderId: null, claimLeaseExpiresAt: null, claimHeartbeatAt: null, claimWorkerId: null,
      claimDevice: null, claimStartedAt: null,
    })
    expect(after.comments[0].content).toMatch(/no longer on this list/)
    expect(after.comments[0].content).toMatch(/back in Ready/)
  })

  it('keeps finished work, and the column of work that is Waiting or in Testing', async () => {
    const { ada, ben, benBot, list } = await sharedList()
    const held = (statusRole: string | null, data: object = {}) =>
      makeTask(list.id, ada.id, { assigneeId: benBot.id, assigneeIds: [benBot.id], statusRole, ...data })
    const [done, waiting, testing] = [await held(null, { completed: true }), await held('waiting'), await held('testing')]

    await removeListMember({ list, member: { id: ben.id }, actor: { id: ada.id } })

    expect(await read(done.id)).toMatchObject({ completed: true, assigneeId: benBot.id, comments: [] })
    expect(await read(waiting.id)).toMatchObject({ statusRole: 'waiting', assigneeId: null })
    expect(await read(testing.id)).toMatchObject({ statusRole: 'testing', assigneeId: null })
  })

  it('stays with the person who shares it', async () => {
    const { ada, ben, benBot, list } = await sharedList()
    const task = await makeTask(list.id, ada.id, { assigneeId: ada.id, assigneeIds: [ada.id, benBot.id], statusRole: 'doing' })
    const led = await makeTask(list.id, ada.id, { assigneeId: benBot.id, assigneeIds: [benBot.id, ada.id], statusRole: 'doing' })
    await removeListMember({ list, member: { id: ben.id }, actor: { id: ada.id } })
    expect(await read(task.id)).toMatchObject({ assigneeId: ada.id, assigneeIds: [ada.id], statusRole: 'doing' })
    expect(await read(led.id)).toMatchObject({ assigneeId: ada.id, assigneeIds: [ada.id], statusRole: 'ready' })
  })

  it('stays with the agent when it can still reach the task through another list', async () => {
    const { ada, ben, benBot, list } = await sharedList()
    const own = await makeList(ben.id, [benBot.id])
    const task = await makeTask(list.id, ada.id, {
      assigneeId: benBot.id, assigneeIds: [benBot.id], statusRole: 'doing', lists: { connect: [{ id: list.id }, { id: own.id }] },
    })
    await removeListMember({ list, member: { id: ben.id }, actor: { id: ada.id } })
    expect(await read(task.id)).toMatchObject({ assigneeId: benBot.id, statusRole: 'doing' })
  })

  it('is not handed to the agent again: list default and handoff return', async () => {
    const { ada, ben, benBot, list } = await sharedList()
    await prisma.taskList.update({ where: { id: list.id }, data: { defaultAssigneeId: benBot.id } })
    const task = await makeTask(list.id, ada.id, { statusRole: 'waiting', handoffReturnAssigneeId: benBot.id })
    await removeListMember({ list, member: { id: ben.id }, actor: { id: ada.id } })
    expect((await prisma.taskList.findUniqueOrThrow({ where: { id: list.id } })).defaultAssigneeId).toBeNull()
    expect((await read(task.id)).handoffReturnAssigneeId).toBeNull()
  })
})

describe('counting the agents left behind before this (ADEV-1374)', () => {
  it('names them and changes nothing', async () => {
    const { ben, benBot, adaBot, list } = await sharedList()
    await prisma.listMember.deleteMany({ where: { listId: list.id, userId: ben.id } })
    const found = await findLeftBehindAgents()
    const here = found.filter(row => row.listId === list.id)
    expect(here).toEqual([{ listId: list.id, agentId: benBot.id, ownerExists: true, openTasks: 0 }])
    expect(await isMember(list.id, benBot.id)).toBe(true)
    expect(await isMember(list.id, adaBot.id)).toBe(true)
  })
})
