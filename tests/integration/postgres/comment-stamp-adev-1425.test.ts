import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1425: `?include=commentStamp` moves when a comment is added, edited or deleted, which the
 * task's own `updatedAt` does not. Real rows, because `@updatedAt` and the grouping are the point.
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
const prefix = runPrefix('stamp')
let GET: (req: NextRequest) => Promise<Response>

beforeAll(async () => {
  prisma = await connectAppPrisma()
  ;({ GET } = await import('@/app/api/v1/tasks/route'))
})

afterAll(async () => {
  if (prisma) {
    await cleanupPrefix(prisma, prefix)
    await prisma.$disconnect()
  }
})

describe('GET /api/v1/tasks?include=commentStamp (ADEV-1425)', () => {
  it('ADEV-1425: changes on a new, an edited and a deleted comment, and only for that task', async () => {
    const user = await prisma.user.create({ data: buildUserCreate({ email: `${prefix}@example.test` }) })
    currentUserId = user.id
    const list = await prisma.taskList.create({ data: buildListCreate(user.id) })
    const task = await prisma.task.create({ data: buildTaskCreate(user.id, list.id, { title: `${prefix}-a` }) })
    const quiet = await prisma.task.create({ data: buildTaskCreate(user.id, list.id, { title: `${prefix}-b` }) })

    const read = async (query = '&include=commentStamp') => {
      const res = await GET(new NextRequest(`http://localhost/api/v1/tasks?listId=${list.id}${query}`))
      const { tasks } = (await res.json()) as { tasks: Array<{ id: string; updatedAt: string; commentStamp?: string }> }
      return { task: tasks.find(t => t.id === task.id)!, quiet: tasks.find(t => t.id === quiet.id)! }
    }

    const none = await read()
    // Client-dated in the past, as an offline comment is: the stamp follows the server's write.
    const first = await prisma.comment.create({
      data: { taskId: task.id, authorId: user.id, content: 'first', createdAt: new Date(task.createdAt.getTime() - 86_400_000) },
    })
    const added = await read()
    await new Promise(resolve => setTimeout(resolve, 5))
    await prisma.comment.update({ where: { id: first.id }, data: { content: 'edited' } })
    const edited = await read()
    await prisma.comment.delete({ where: { id: first.id } })
    const deleted = await read()

    expect(new Set([none, added, edited].map(r => r.task.commentStamp)).size).toBe(3)
    expect(deleted.task.commentStamp).toBe(none.task.commentStamp)
    expect(deleted.task.commentStamp).not.toBe(edited.task.commentStamp)
    // Why the stamp exists: the task itself never moved.
    expect(edited.task.updatedAt).toBe(none.task.updatedAt)
    expect(edited.quiet.commentStamp).toBe(none.quiet.commentStamp)

    expect((await read('')).task).not.toHaveProperty('commentStamp')
  })
})
