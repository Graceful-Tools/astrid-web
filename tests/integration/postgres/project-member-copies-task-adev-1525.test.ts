import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { requireTaskAccess } from '@/lib/api-auth-middleware'
import { batchCopyTask } from '@/lib/task-batch-copy'
import { copyTaskForUser } from '@/lib/task-copy-flow'
import { mintTaskAttachmentUpload } from '@/services/task-attachment-upload.service'
import { getTaskForUser } from '@/services/task.service'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, listIdsForTask, runPrefix } from './support/db'

const caller = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: caller.userId, source: 'oauth', scopes: ['*'], isAIAgent: false,
    user: { id: caller.userId, email: 'caller@example.test', name: null, isAIAgent: false },
  })),
}))

/**
 * Regression for ADEV-1525: someone in a project with no seat of their own on one of its
 * lists could open and edit a task there but was refused when copying it, because the
 * query behind the check left the project's people out. Real rows: the bug was in what
 * the query selected, which a mocked client cannot notice.
 */
let prisma: PrismaClient
const prefix = runPrefix('project-copy')

const ROLES = ['listOwner', 'projectOwner', 'projectMember', 'viewerInProject', 'viewer', 'stranger'] as const
type Role = (typeof ROLES)[number]
const id = {} as Record<Role, string>
const ownList = {} as Record<Role, string>

const IN_PROJECT = ['projectOwner', 'projectMember', 'viewerInProject'] as const
const OUTSIDE = ['viewer', 'stranger'] as const

let taskId: string
let commentId: string

beforeAll(async () => {
  prisma = await connectAppPrisma()
  for (const role of ROLES) {
    const user = await prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${role}@example.test` }) })
    id[role] = user.id
    ownList[role] = (await prisma.taskList.create({ data: buildListCreate(user.id) })).id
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
  const projectList = await prisma.taskList.create({
    data: buildListCreate(id.listOwner, {
      project: { connect: { id: project.id } },
      listMembers: {
        create: [
          { userId: id.viewer, role: 'viewer' },
          { userId: id.viewerInProject, role: 'viewer' },
        ],
      },
    }),
  })
  const task = await prisma.task.create({
    data: buildTaskCreate(id.listOwner, projectList.id, { title: `${prefix}-source` }),
  })
  taskId = task.id
  commentId = (await prisma.comment.create({ data: { taskId, authorId: id.listOwner, content: 'Hello' } })).id
})

afterAll(async () => {
  if (prisma) {
    await cleanupPrefix(prisma, prefix)
    await prisma.$disconnect()
  }
})

const copyOne = (role: Role) => copyTaskForUser({ taskId, userId: id[role], targetListId: ownList[role] })
const copyBatch = (role: Role) =>
  batchCopyTask({ taskId, userId: id[role], targetListIds: [ownList[role]], assigneeProvided: false })

const COPIES = [['single', copyOne], ['batch', copyBatch]] as const

describe.each(COPIES)('ADEV-1525: the %s copy', (_form, copy) => {
  it.each(IN_PROJECT)('lets a %s copy a task they can edit', async role => {
    await expect(requireTaskAccess(id[role], taskId)).resolves.toBeUndefined()
    const result = await copy(role)
    expect(result).toMatchObject({ ok: true })
    if (!result.ok) return
    expect(await listIdsForTask(prisma, result.task.id as string)).toEqual([ownList[role]])
  })

  // On purpose: copying a task off a private list takes the same role as working on it.
  it.each(OUTSIDE)('refuses a %s with no project role', async role => {
    expect(await copy(role)).toMatchObject({ ok: false, status: 403 })
  })
})

describe('ADEV-1525: the other checks that ask the same rule', () => {
  const readComments = async (role: Role) => {
    caller.userId = id[role]
    const { GET } = await import('@/app/api/v1/tasks/[id]/comments/route')
    const request = new NextRequest(`http://localhost/api/v1/tasks/${taskId}/comments`)
    return (await GET(request, { params: Promise.resolve({ id: taskId }) })).status
  }
  const readComment = async (role: Role) => {
    caller.userId = id[role]
    const { GET } = await import('@/app/api/v1/comments/[id]/route')
    const request = new NextRequest(`http://localhost/api/v1/comments/${commentId}`)
    return (await GET(request, { params: Promise.resolve({ id: commentId }) })).status
  }
  const mint = (role: Role) =>
    mintTaskAttachmentUpload({ taskId, userId: id[role], authorId: id[role], fileName: 'shot.png' })

  it.each(IN_PROJECT)('a %s may act on the task, read its comments and attach an image', async role => {
    expect(await getTaskForUser(taskId, id[role])).toMatchObject({ ok: true })
    expect(await readComments(role)).toBe(200)
    expect(await readComment(role)).toBe(200)
    expect(await mint(role)).toMatchObject({ ok: true })
  })

  it('a stranger is still refused everywhere', async () => {
    expect(await getTaskForUser(taskId, id.stranger)).toMatchObject({ ok: false, status: 403 })
    expect(await readComments('stranger')).toBe(404)
    expect(await readComment('stranger')).toBe(403)
    expect(await mint('stranger')).toMatchObject({ ok: false, status: 404 })
  })
})
