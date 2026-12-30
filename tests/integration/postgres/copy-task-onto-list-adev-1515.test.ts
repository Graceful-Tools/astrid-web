import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { batchCopyTask } from '@/lib/task-batch-copy'
import { copyTaskForUser } from '@/lib/task-copy-flow'
import { createTaskWithSideEffects } from '@/services/task.service'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, listIdsForTask, runPrefix } from './support/db'

/**
 * Regression for ADEV-1515: copying a task onto a list had its own permission
 * query, so a read-only seat was enough and a project role was not, the reverse
 * of adding a task there. Real rows: the bug was in what the query matched,
 * which a mocked client cannot notice.
 */
let prisma: PrismaClient
const prefix = runPrefix('copy-onto')

const ROLES = ['listOwner', 'listMember', 'projectOwner', 'projectMember', 'viewer', 'stranger'] as const
type Role = (typeof ROLES)[number]
const id = {} as Record<Role, string>

let projectList: string
let collaborativeList: string
let copyOnlyList: string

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
      members: { create: [{ userId: id.projectMember, role: 'member' }] },
    },
  })
  const createList = async (overrides: Parameters<typeof buildListCreate>[1]) =>
    (await prisma.taskList.create({ data: buildListCreate(id.listOwner, overrides) })).id

  projectList = await createList({
    project: { connect: { id: project.id } },
    listMembers: {
      create: [
        { userId: id.listMember, role: 'member' },
        { userId: id.viewer, role: 'viewer' },
      ],
    },
  })
  collaborativeList = await createList({ privacy: 'PUBLIC', publicListType: 'collaborative' })
  copyOnlyList = await createList({ privacy: 'PUBLIC', publicListType: 'copy_only' })
})

afterAll(async () => {
  if (prisma) {
    await cleanupPrefix(prisma, prefix)
    await prisma.$disconnect()
  }
})

/** A task of the person's own, on no list: only the target decides the answer. */
async function ownTask(role: Role): Promise<string> {
  const own = await createTaskWithSideEffects({ input: { title: `${prefix}-${role}`, listIds: [] }, actorId: id[role] })
  if (!own.ok) throw new Error(own.error)
  return own.task.id
}

const COPIES = {
  single: async (role: Role, listId: string) =>
    copyTaskForUser({ taskId: await ownTask(role), userId: id[role], targetListId: listId }),
  batch: async (role: Role, listId: string) =>
    batchCopyTask({ taskId: await ownTask(role), userId: id[role], targetListIds: [listId], assigneeProvided: false }),
}

const tasksOn = (listId: string) => prisma.task.count({ where: { lists: { some: { id: listId } } } })

describe.each(['single', 'batch'] as const)('ADEV-1515: the %s copy asks the rule adding a task asks', form => {
  const copy = COPIES[form]

  it.each(['listOwner', 'listMember', 'projectOwner', 'projectMember'] as const)('%s may copy onto the list', async role => {
    const result = await copy(role, projectList)
    expect(result).toMatchObject({ ok: true })
    if (!result.ok) return
    expect(await listIdsForTask(prisma, result.task.id as string)).toEqual([projectList])
  })

  it.each(['viewer', 'stranger'] as const)('a %s is refused, and nothing is written', async role => {
    const before = await tasksOn(projectList)
    expect(await copy(role, projectList)).toMatchObject({ ok: false, status: 403 })
    expect(await tasksOn(projectList)).toBe(before)
  })

  it('a stranger is refused on a copy-only public list, and a missing list is refused', async () => {
    expect(await copy('stranger', copyOnlyList)).toMatchObject({ ok: false, status: 403 })
    expect(await copy('stranger', 'no-such-list')).toMatchObject({ ok: false, status: 403 })
  })
})

describe('ADEV-1515: collaborative public lists stay as they were', () => {
  it('the single copy lets anyone in', async () => {
    expect(await COPIES.single('stranger', collaborativeList)).toMatchObject({ ok: true })
  })

  it('the batch copy still needs a role on the list', async () => {
    expect(await COPIES.batch('stranger', collaborativeList)).toMatchObject({ ok: false, status: 403 })
    expect(await COPIES.batch('listOwner', collaborativeList)).toMatchObject({ ok: true })
  })
})
