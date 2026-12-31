import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1629: a list went on naming somebody as its default assignee after they had left it by any
 * way but the older members route. Every way out is run against real rows; only sign-in is replaced.
 */
let currentUserId = ''
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: currentUserId, source: 'oauth', scopes: ['*'], isAIAgent: false,
    user: { id: currentUserId, email: 'caller@example.test', name: 'Caller', isAIAgent: false },
  })),
}))

const prefix = runPrefix('defaultleaves')
const UNASSIGNED = 'unassigned'

let prisma: PrismaClient
let count = 0

const person = (name: string) =>
  prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}-${++count}@example.test` }) })

const makeList = (ownerId: string, memberIds: string[], data: object) =>
  prisma.taskList.create({
    data: {
      ownerId, name: 'Shared', color: '#2563eb', privacy: 'SHARED',
      listMembers: { create: memberIds.map(userId => ({ userId, role: 'member' })) },
      ...data,
    },
    include: { listMembers: true },
  })

const defaultOf = async (id: string) =>
  (await prisma.taskList.findUniqueOrThrow({ where: { id }, select: { defaultAssigneeId: true } })).defaultAssigneeId

/** Ada owns the list; Ben is a member and its default assignee. */
async function sharedList() {
  const [ada, ben] = [await person('ada'), await person('ben')]
  return { ada, ben, list: await makeList(ada.id, [ben.id], { defaultAssigneeId: ben.id }) }
}

/** Ada owns the project and its list. Ben, the list's default, is in the project. */
async function projectList({ ownSeat = false } = {}) {
  const [ada, ben] = [await person('ada'), await person('ben')]
  const project = await prisma.project.create({
    data: { name: 'P', color: '#2563eb', ownerId: ada.id, members: { create: { userId: ben.id } } },
  })
  const list = await makeList(ada.id, ownSeat ? [ben.id] : [], { projectId: project.id, defaultAssigneeId: ben.id })
  return { ada, ben, project, list }
}

async function call(userId: string, method: string, handler: unknown, params: object, body?: object) {
  currentUserId = userId
  const request = new NextRequest('http://localhost/api/v1/x', { method, ...(body ? { body: JSON.stringify(body) } : {}) })
  const run = handler as (req: NextRequest, ctx: { params: Promise<object> }) => Promise<Response>
  const response = await run(request, { params: Promise.resolve(params) })
  return { status: response.status, body: await response.json() }
}

beforeAll(async () => {
  prisma = await connectAppPrisma()
}, 60_000)

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('a list stops naming somebody who has left it as its default assignee (ADEV-1629)', () => {
  it('when they are removed through v1', async () => {
    const { ada, ben, list } = await sharedList()
    const { DELETE } = await import('@/app/api/v1/lists/[id]/members/[userId]/route')
    expect((await call(ada.id, 'DELETE', DELETE, { id: list.id, userId: ben.id })).status).toBe(200)
    expect(await defaultOf(list.id)).toBe(UNASSIGNED)
  })

  it('when they leave through v1', async () => {
    const { ben, list } = await sharedList()
    const { POST } = await import('@/app/api/v1/lists/[id]/leave/route')
    expect((await call(ben.id, 'POST', POST, { id: list.id })).status).toBe(200)
    expect(await defaultOf(list.id)).toBe(UNASSIGNED)
  })

  it('when an owner hands the list over and leaves', async () => {
    const { ada, ben, list } = await sharedList()
    await prisma.taskList.update({ where: { id: list.id }, data: { defaultAssigneeId: ada.id } })
    const { transferListOwnership } = await import('@/lib/list-ownership-transfer')
    expect(await transferListOwnership({ listId: list.id, currentUserId: ada.id, newOwnerId: ben.id })).toEqual({ ok: true })
    expect(await defaultOf(list.id)).toBe(UNASSIGNED)
  })

  it('when the list is moved out of the project, and the answer says so', async () => {
    const { ada, list } = await projectList()
    const { PUT } = await import('@/app/api/v1/lists/[id]/route')
    const answer = await call(ada.id, 'PUT', PUT, { id: list.id }, { projectId: null })
    expect(answer.status).toBe(200)
    expect(await defaultOf(list.id)).toBe(UNASSIGNED)
    expect(answer.body.list.defaultAssigneeId).toBe(UNASSIGNED)
  })

  it('when the project is deleted', async () => {
    const { ada, project, list } = await projectList()
    const { DELETE } = await import('@/app/api/v1/projects/[id]/route')
    expect((await call(ada.id, 'DELETE', DELETE, { id: project.id })).status).toBe(200)
    expect(await defaultOf(list.id)).toBe(UNASSIGNED)
  })

  it('when they are taken out of the project', async () => {
    const { ada, ben, project, list } = await projectList()
    const { removeProjectMember } = await import('@/services/project-member.service')
    await removeProjectMember({ projectId: project.id, userId: ben.id, actor: { id: ada.id } })
    expect(await defaultOf(list.id)).toBe(UNASSIGNED)
  })

  it('when they delete their account, on every list', async () => {
    const { ada, ben, list } = await sharedList()
    const other = await makeList(ada.id, [ben.id], { defaultAssigneeId: ben.id })
    const { deleteUserWithAgentSeats } = await import('@/services/departed-member-agents.service')
    await deleteUserWithAgentSeats(ben.id)
    expect([await defaultOf(list.id), await defaultOf(other.id)]).toEqual([UNASSIGNED, UNASSIGNED])
  })
})

describe('the default stays (ADEV-1629)', () => {
  it('when they lose their own seat but still have the list through its project', async () => {
    const { ada, ben, list } = await projectList({ ownSeat: true })
    const { removeListMember } = await import('@/services/list-member.service')
    expect(await removeListMember({ list, member: { id: ben.id }, actor: { id: ada.id } })).toBe(true)
    expect(await defaultOf(list.id)).toBe(ben.id)
  })

  it('when the project goes but they have a seat of their own', async () => {
    const { ada, ben, project, list } = await projectList({ ownSeat: true })
    const { DELETE } = await import('@/app/api/v1/projects/[id]/route')
    expect((await call(ada.id, 'DELETE', DELETE, { id: project.id })).status).toBe(200)
    expect(await defaultOf(list.id)).toBe(ben.id)
  })

  it('when it is somebody else who leaves, and on lists they did not leave', async () => {
    const { ada, ben, list } = await sharedList()
    const cat = await person('cat')
    await prisma.listMember.create({ data: { listId: list.id, userId: cat.id, role: 'member' } })
    const other = await makeList(ada.id, [cat.id], { defaultAssigneeId: cat.id })
    const { leaveList } = await import('@/lib/list-leave')
    expect(await leaveList({ listId: list.id, userId: cat.id })).toEqual({ ok: true })
    expect([await defaultOf(list.id), await defaultOf(other.id)]).toEqual([ben.id, cat.id])
  })
})
