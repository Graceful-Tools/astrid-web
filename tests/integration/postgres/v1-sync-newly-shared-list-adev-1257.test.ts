import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1257: a list shared with someone after their last sync reaches them in the
 * next delta, with its older tasks, though neither the list nor a task changed.
 * Real route handlers, real Postgres; only authentication is replaced.
 */
let currentUserId = ''
vi.mock('@/lib/api-auth-middleware', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/api-auth-middleware')>()
  return {
    ...actual,
    authenticateAPI: vi.fn(async () => ({
      userId: currentUserId,
      source: 'oauth',
      scopes: ['*'],
      isAIAgent: false,
      user: { id: currentUserId, email: 'caller@example.test', name: 'Caller', isAIAgent: false },
    })),
  }
})

let prisma: PrismaClient
const prefix = runPrefix('shared1257')
let GET_TASKS: (req: NextRequest) => Promise<Response>
let GET_LISTS: (req: NextRequest) => Promise<Response>
let PUT_LIST: (req: NextRequest, context: { params: Promise<{ id: string }> }) => Promise<Response>
let createProjectFromList: typeof import('@/lib/projects-service').createProjectFromList
let recordDeletion: typeof import('@/lib/deletion-log').recordDeletion

const OLD = '2026-01-01T00:00:00.000Z'
const CURSOR = '2026-02-01T00:00:00.000Z'
const AFTER = new Date('2026-03-01T00:00:00.000Z')

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-04-01T00:00:00.000Z'))
  prisma = await connectAppPrisma()
  ;({ GET: GET_TASKS } = await import('@/app/api/v1/tasks/route'))
  ;({ GET: GET_LISTS } = await import('@/app/api/v1/lists/route'))
  ;({ PUT: PUT_LIST } = await import('@/app/api/v1/lists/[id]/route'))
  ;({ createProjectFromList } = await import('@/lib/projects-service'))
  ;({ recordDeletion } = await import('@/lib/deletion-log'))
})

afterAll(async () => {
  vi.useRealTimers()
  if (prisma) {
    await cleanupPrefix(prisma, prefix)
    await prisma.$disconnect()
  }
})

beforeEach(() => {
  currentUserId = ''
})

async function newUser(tag: string) {
  return prisma.user.create({
    data: buildUserCreate({ email: `${prefix}-${tag}-${Math.random().toString(36).slice(2)}@example.test` }),
  })
}

/** A list nobody has touched since before the cursor, with one old task. */
async function seedOldList() {
  const owner = await newUser('owner')
  const member = await newUser('member')
  const list = await prisma.taskList.create({ data: buildListCreate(owner.id) })
  const task = await prisma.task.create({
    data: buildTaskCreate(owner.id, list.id, { title: `${prefix}-old` }),
  })
  await prisma.$executeRaw`UPDATE "TaskList" SET "updatedAt" = ${new Date(OLD)} WHERE id = ${list.id}`
  await prisma.$executeRaw`UPDATE "Task" SET "updatedAt" = ${new Date(OLD)} WHERE id = ${task.id}`
  return { owner, member, list, task }
}

async function addMember(listId: string, userId: string, createdAt: Date) {
  await prisma.listMember.create({ data: { listId, userId, role: 'member', createdAt } })
}

async function delta() {
  const query = `updatedSince=${encodeURIComponent(CURSOR)}`
  const listsRes = await GET_LISTS(new NextRequest(`http://localhost/api/v1/lists?${query}`))
  const tasksRes = await GET_TASKS(new NextRequest(`http://localhost/api/v1/tasks?${query}`))
  expect(listsRes.status).toBe(200)
  expect(tasksRes.status).toBe(200)
  const lists = (await listsRes.json()) as { lists: Array<{ id: string }>; deletedIds?: string[] }
  const tasks = (await tasksRes.json()) as { tasks: Array<{ id: string }> }
  return { lists, tasks }
}

describe('delta sync of a newly shared list (ADEV-1257)', () => {
  it('returns an old list and its old tasks once the caller was added after the cursor', async () => {
    const { member, list, task } = await seedOldList()
    await addMember(list.id, member.id, AFTER)
    currentUserId = member.id

    const { lists, tasks } = await delta()

    expect(lists.lists.map(l => l.id)).toEqual([list.id])
    expect(tasks.tasks.map(t => t.id)).toEqual([task.id])
  })

  it('does not resend a list the caller joined before the cursor', async () => {
    const { member, list } = await seedOldList()
    await addMember(list.id, member.id, new Date(OLD))
    currentUserId = member.id

    const { lists, tasks } = await delta()

    expect(lists.lists).toEqual([])
    expect(tasks.tasks).toEqual([])
  })

  it('returns the list and does not delete it when removed and re-added between syncs', async () => {
    const { member, list, task } = await seedOldList()
    // Removal wrote a tombstone for this person, then they were added back.
    await recordDeletion('list', list.id, [member.id])
    await prisma.$executeRaw`UPDATE "DeletionLog" SET "deletedAt" = ${AFTER} WHERE "entityId" = ${list.id}`
    await addMember(list.id, member.id, new Date('2026-03-02T00:00:00.000Z'))
    currentUserId = member.id

    const { lists, tasks } = await delta()

    expect(lists.lists.map(l => l.id)).toEqual([list.id])
    expect(lists.deletedIds).toEqual([])
    expect(tasks.tasks.map(t => t.id)).toEqual([task.id])
  })

  it('still deletes the list when the caller was only removed', async () => {
    const { member, list } = await seedOldList()
    await recordDeletion('list', list.id, [member.id])
    await prisma.$executeRaw`UPDATE "DeletionLog" SET "deletedAt" = ${AFTER} WHERE "entityId" = ${list.id}`
    currentUserId = member.id

    const { lists, tasks } = await delta()

    expect(lists.deletedIds).toEqual([list.id])
    expect(lists.lists).toEqual([])
    expect(tasks.tasks).toEqual([])
  })

  it('returns the lists of a project the caller joined after the cursor', async () => {
    const { owner, member, list, task } = await seedOldList()
    const project = await prisma.project.create({
      data: { name: `${prefix}-project`, ownerId: owner.id, color: '#3b82f6' },
    })
    await prisma.taskList.update({ where: { id: list.id }, data: { projectId: project.id } })
    await prisma.$executeRaw`UPDATE "TaskList" SET "updatedAt" = ${new Date(OLD)} WHERE id = ${list.id}`
    await prisma.projectMember.create({
      data: { projectId: project.id, userId: member.id, role: 'member', createdAt: AFTER },
    })
    currentUserId = member.id

    const { lists, tasks } = await delta()

    expect(lists.lists.map(l => l.id)).toEqual([list.id])
    expect(tasks.tasks.map(t => t.id)).toEqual([task.id])
  })
})

describe('delta sync of a list that moved into a project (ADEV-1599)', () => {
  /** A project the member has belonged to since before the cursor. */
  async function seedOldProject(ownerId: string, memberId: string) {
    const project = await prisma.project.create({
      data: { name: `${prefix}-project`, ownerId, color: '#3b82f6' },
    })
    await prisma.projectMember.create({
      data: { projectId: project.id, userId: memberId, role: 'member', createdAt: new Date(OLD) },
    })
    return project
  }

  async function saveList(listId: string, actorId: string, body: Record<string, unknown>) {
    currentUserId = actorId
    const res = await PUT_LIST(
      new NextRequest(`http://localhost/api/v1/lists/${listId}`, { method: 'PUT', body: JSON.stringify(body) }),
      { params: Promise.resolve({ id: listId }) },
    )
    expect(res.status).toBe(200)
  }

  it('gives a project member the older tasks of a list moved in after the cursor', async () => {
    const { owner, member, list, task } = await seedOldList()
    const project = await seedOldProject(owner.id, member.id)
    await saveList(list.id, owner.id, { projectId: project.id })
    currentUserId = member.id

    const { lists, tasks } = await delta()

    expect(lists.lists.map(l => l.id)).toEqual([list.id])
    expect(tasks.tasks.map(t => t.id)).toEqual([task.id])
  })

  it('gives them to the project owner when a project admin moved the list in', async () => {
    const { owner: admin, member: projectOwner, list, task } = await seedOldList()
    const project = await seedOldProject(projectOwner.id, admin.id)
    await prisma.projectMember.updateMany({ where: { projectId: project.id }, data: { role: 'admin' } })
    await saveList(list.id, admin.id, { projectId: project.id })
    currentUserId = projectOwner.id

    expect((await delta()).tasks.tasks.map(t => t.id)).toEqual([task.id])
  })

  it('gives them to someone already in the project when a list with goals becomes its board', async () => {
    const { owner, member, list, task } = await seedOldList()
    const project = await seedOldProject(owner.id, member.id)
    await prisma.project.update({ where: { id: project.id }, data: { goalsOnly: true } })
    await prisma.taskList.update({ where: { id: list.id }, data: { goalsProjectId: project.id } })
    expect(await createProjectFromList(owner.id, list.id)).not.toHaveProperty('error')
    currentUserId = member.id

    expect((await delta()).tasks.tasks.map(t => t.id)).toEqual([task.id])
  })

  it('does not resend the tasks when a later save repeats the project it is already in', async () => {
    const { owner, member, list } = await seedOldList()
    const project = await seedOldProject(owner.id, member.id)
    await prisma.taskList.update({ where: { id: list.id }, data: { projectId: project.id } })
    await saveList(list.id, owner.id, { name: `${prefix}-renamed`, projectId: project.id })
    currentUserId = member.id

    const { lists, tasks } = await delta()

    expect(lists.lists.map(l => l.id)).toEqual([list.id])
    expect(tasks.tasks).toEqual([])
  })

  it('gives nothing to someone outside the project, or once the list has left it', async () => {
    const { owner, member, list } = await seedOldList()
    const stranger = await newUser('stranger')
    const project = await seedOldProject(owner.id, member.id)
    await saveList(list.id, owner.id, { projectId: project.id })
    currentUserId = stranger.id
    expect((await delta()).tasks.tasks).toEqual([])

    await saveList(list.id, owner.id, { projectId: null })
    currentUserId = member.id
    expect((await delta()).tasks.tasks).toEqual([])
  })
})
