import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { addComment } from '@/app/api/mcp/operations/handlers/comment-operations'
import { updateList } from '@/app/api/mcp/operations/handlers/list-operations'
import {
  addTaskAttachment,
  deleteTask,
  updateTask,
} from '@/app/api/mcp/operations/handlers/task-operations'
import { requireTaskAccess } from '@/lib/api-auth-middleware'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * Regression for ADEV-1405: the task handlers behind /api/mcp/operations let a
 * read-only seat, and someone who only sees the task through a shared GitHub
 * label, edit and delete it. The v1 routes refuse both. Real rows: Postgres
 * decides who matches the query.
 */
let prisma: PrismaClient
const prefix = runPrefix('mcp-task-write')

const ROLES = ['owner', 'member', 'viewer', 'shouty-viewer', 'assignee', 'label-viewer', 'stranger', 'poster'] as const
type Role = (typeof ROLES)[number]
const id = {} as Record<Role, string>

let teamList: string
let labelList: string
let publicList: string
let taskId: string

beforeAll(async () => {
  prisma = await connectAppPrisma()
  for (const role of ROLES) {
    const user = await prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${role}@example.test` }) })
    id[role] = user.id
  }

  const createList = async (overrides: Parameters<typeof buildListCreate>[1]) =>
    (await prisma.taskList.create({ data: buildListCreate(id.owner, overrides) })).id

  teamList = await createList({
    listMembers: {
      create: [
        { userId: id.member, role: 'member' },
        { userId: id.viewer, role: 'viewer' },
        { userId: id['shouty-viewer'], role: 'VIEWER' },
      ],
    },
  })
  labelList = await createList({ listType: 'label', remoteNodeId: `${prefix}-label` })
  publicList = await createList({ privacy: 'PUBLIC', publicListType: 'collaborative' })

  // The label is also on a task of the label viewer's own list, which is what
  // makes the label list visible to them.
  const ownList = await prisma.taskList.create({ data: buildListCreate(id['label-viewer']) })
  await prisma.task.create({
    data: buildTaskCreate(id['label-viewer'], ownList.id, {
      title: `${prefix}-labelled`,
      lists: { connect: [{ id: ownList.id }, { id: labelList }] },
    }),
  })
})

beforeEach(async () => {
  const task = await prisma.task.create({
    data: buildTaskCreate(id.owner, teamList, {
      title: `${prefix}-team-task`,
      isPrivate: false,
      assignee: { connect: { id: id.assignee } },
      lists: { connect: [{ id: teamList }, { id: labelList }] },
    }),
  })
  taskId = task.id
})

afterAll(async () => {
  if (prisma) {
    await cleanupPrefix(prisma, prefix)
    await prisma.$disconnect()
  }
})

const WRITERS: Role[] = ['owner', 'member', 'assignee']
const READERS: Role[] = ['viewer', 'shouty-viewer', 'label-viewer', 'stranger']
const REFUSED = /access denied/i
const FILE = { name: 'spec.pdf', url: 'https://example.test/spec.pdf' }

const taskRow = () =>
  prisma.task.findUnique({ where: { id: taskId }, include: { attachments: true } })

describe('ADEV-1405: MCP task writes follow the v1 write rule', () => {
  it.each(WRITERS)('%s may edit, attach to and delete the task', async role => {
    await expect(requireTaskAccess(id[role], taskId)).resolves.toBeUndefined()

    await updateTask('', taskId, { priority: 3 }, id[role])
    await addTaskAttachment('', taskId, FILE, id[role])
    expect(await taskRow()).toMatchObject({ priority: 3, attachments: [{ name: FILE.name }] })

    await deleteTask('', taskId, id[role])
    expect(await taskRow()).toBeNull()
  })

  describe.each(READERS)('%s', role => {
    it('is refused by v1 too', async () => {
      await expect(requireTaskAccess(id[role], taskId)).rejects.toThrow(REFUSED)
    })

    it('may not edit the task', async () => {
      await expect(updateTask('', taskId, { title: 'Taken over' }, id[role])).rejects.toThrow(REFUSED)
      expect(await taskRow()).toMatchObject({ title: `${prefix}-team-task` })
    })

    it('may not delete the task', async () => {
      await expect(deleteTask('', taskId, id[role])).rejects.toThrow(REFUSED)
      expect(await taskRow()).not.toBeNull()
    })

    it('may not attach a file to the task', async () => {
      await expect(addTaskAttachment('', taskId, FILE, id[role])).rejects.toThrow(REFUSED)
      expect(await taskRow()).toMatchObject({ attachments: [] })
    })
  })
})

describe('ADEV-1405: collaborative public lists', () => {
  async function publicTask() {
    const task = await prisma.task.create({
      data: buildTaskCreate(id.poster, publicList, { title: `${prefix}-public-task`, isPrivate: false }),
    })
    return task.id
  }

  it('the creator may edit their own task', async () => {
    await expect(updateTask('', await publicTask(), { priority: 2 }, id.poster)).resolves.toMatchObject({
      task: { priority: 2 },
    })
  })

  it('nobody else may, the list owner included', async () => {
    const task = await publicTask()
    for (const role of ['stranger', 'owner'] as const) {
      await expect(updateTask('', task, { priority: 2 }, id[role])).rejects.toThrow(REFUSED)
    }
  })
})

describe('ADEV-1405: MCP comments', () => {
  it('a viewer may comment, as in v1', async () => {
    await expect(addComment('', taskId, { content: 'Looks good' }, { userId: id.viewer, source: 'session' })).resolves.toMatchObject({ success: true })
  })

  it.each(['label-viewer', 'stranger'] as const)('%s may not comment', async role => {
    await expect(addComment('', taskId, { content: 'Hello' }, { userId: id[role], source: 'session' })).rejects.toThrow(REFUSED)
  })
})

describe('ADEV-1405: MCP update_list', () => {
  it('does not let the caller choose whose AI key the list uses', async () => {
    await updateList('', teamList, { color: '#123456', aiAgentConfiguredBy: id.stranger }, id.owner)
    expect(await prisma.taskList.findUnique({ where: { id: teamList } })).toMatchObject({
      color: '#123456',
      aiAgentConfiguredBy: null,
    })
  })
})
