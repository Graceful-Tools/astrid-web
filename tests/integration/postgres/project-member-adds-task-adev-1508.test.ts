import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { requireTaskAccess } from '@/lib/api-auth-middleware'
import { createTaskWithSideEffects, updateTaskWithSideEffects } from '@/services/task.service'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, listIdsForTask, runPrefix } from './support/db'

/**
 * Regression for ADEV-1508: someone in a project with no seat of their own on one
 * of its lists could edit that list's tasks but was refused when adding one. The
 * add check loaded the list without its project. Real rows: the bug was in what
 * the query selected, which a mocked client cannot notice.
 */
let prisma: PrismaClient
const prefix = runPrefix('project-add')

const ROLES = ['listOwner', 'projectOwner', 'projectMember', 'viewerInProject', 'viewer', 'stranger'] as const
type Role = (typeof ROLES)[number]
const id = {} as Record<Role, string>

let projectList: string
let publicProjectList: string
let statusList: string

beforeAll(async () => {
  prisma = await connectAppPrisma()
  for (const role of ROLES) {
    const user = await prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${role}@example.test` }) })
    id[role] = user.id
  }
  const project = await prisma.project.create({
    data: {
      name: `${prefix}-project`,
      color: '#3b82f6',
      ownerId: id.projectOwner,
      members: {
        create: [
          { userId: id.projectMember, role: 'member' },
          { userId: id.viewerInProject, role: 'member' },
        ],
      },
    },
  })
  const createList = async (overrides: Parameters<typeof buildListCreate>[1]) =>
    (await prisma.taskList.create({
      data: buildListCreate(id.listOwner, { project: { connect: { id: project.id } }, ...overrides }),
    })).id

  projectList = await createList({
    listMembers: {
      create: [
        { userId: id.viewer, role: 'viewer' },
        { userId: id.viewerInProject, role: 'viewer' },
      ],
    },
  })
  publicProjectList = await createList({ privacy: 'PUBLIC', publicListType: 'copy_only' })
  statusList = await createList({ listType: 'status' })
})

afterAll(async () => {
  if (prisma) {
    await cleanupPrefix(prisma, prefix)
    await prisma.$disconnect()
  }
})

const create = (role: Role, listIds: string[]) =>
  createTaskWithSideEffects({ input: { title: `${prefix}-${role}`, listIds }, actorId: id[role] })

/** A task of the person's own, on no list, then put on `listId`. */
async function moveOnto(role: Role, listId: string) {
  const own = await create(role, [])
  if (!own.ok) throw new Error(own.error)
  const result = await updateTaskWithSideEffects({
    taskId: own.task.id,
    actorId: id[role],
    actorName: role,
    intent: { listIds: [listId] },
  })
  return { result, taskId: own.task.id }
}

describe('ADEV-1508: a project role lets someone add tasks to the project\'s lists', () => {
  it.each(['projectOwner', 'projectMember', 'viewerInProject'] as const)('%s may create a task and edit it', async role => {
    const result = await create(role, [projectList])
    expect(result).toMatchObject({ ok: true })
    if (!result.ok) return
    expect(await listIdsForTask(prisma, result.task.id)).toEqual([projectList])
    await expect(requireTaskAccess(id[role], result.task.id)).resolves.toBeUndefined()
  })

  it.each(['projectOwner', 'projectMember'] as const)('%s may move a task onto the list', async role => {
    const { result, taskId } = await moveOnto(role, projectList)
    expect(result).toMatchObject({ ok: true })
    expect(await listIdsForTask(prisma, taskId)).toEqual([projectList])
  })

  it('a project member may add to the project\'s copy-only public list', async () => {
    expect(await create('projectMember', [publicProjectList])).toMatchObject({ ok: true })
  })
})

describe('ADEV-1508: nobody else gains the right to add', () => {
  it.each([
    ['viewer', 'the list they only read'],
    ['stranger', 'a list they have no part in'],
  ] as const)('%s is refused on %s, creating or moving', async role => {
    expect(await create(role, [projectList])).toMatchObject({ ok: false, status: 403 })
    const { result, taskId } = await moveOnto(role, projectList)
    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(await listIdsForTask(prisma, taskId)).toEqual([])
  })

  it('a stranger is refused on a copy-only public list', async () => {
    expect(await create('stranger', [publicProjectList])).toMatchObject({ ok: false, status: 403 })
  })

  it('a read-only seat on one list does not open the board\'s status columns', async () => {
    expect(await create('viewer', [statusList])).toMatchObject({ ok: false, status: 403 })
  })
})
