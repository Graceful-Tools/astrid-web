import type { Prisma, PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TASK_COMMENTS_LIST_LIMIT } from '@/lib/task-query-utils'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1723: comments moved from Prisma 7 to Prisma 8. Written against the Prisma 7 code and passed
 * there first. Every expected row is read back with Prisma 7, in the shape the route answered before
 * the move, so a column or relation that went missing fails here.
 */
const caller = vi.hoisted(() => ({ id: '', isAIAgent: false }))
const broadcast = vi.hoisted(() => vi.fn())
const authenticate = async () => ({
  userId: caller.id,
  source: 'oauth',
  scopes: ['*'],
  isAIAgent: caller.isAIAgent,
  user: { id: caller.id, email: 'caller@example.test', name: 'Caller', isAIAgent: caller.isAIAgent },
})
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(authenticate),
}))
vi.mock('@/lib/agent-protocol', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/agent-protocol')>()),
  authenticateAgentRequest: vi.fn(authenticate),
}))
vi.mock('@/lib/sse-utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/sse-utils')>()),
  broadcastToUsers: broadcast,
}))

const prefix = runPrefix('comments-prisma8')
const fileColumns = { select: { id: true, originalName: true, mimeType: true, fileSize: true, createdAt: true } }
const person = { id: true, name: true, email: true, image: true }
const CREATED = { author: { select: { ...person, isAIAgent: true } }, secureFiles: fileColumns } satisfies Prisma.CommentInclude
const EDITED = { author: { select: person }, secureFiles: fileColumns } satisfies Prisma.CommentInclude
const ALONE = { author: { select: person }, secureFiles: true } satisfies Prisma.CommentInclude

let prisma: PrismaClient
const id = {} as Record<'owner' | 'member' | 'admin' | 'projectMember' | 'outsider' | 'agent', string>
let listId: string
let taskId: string

type Handler = (req: NextRequest, context: { params: Promise<{ id: string }> }) => Promise<Response>
let onTask: { GET: Handler; POST: Handler }
let one: { GET: Handler; PUT: Handler; DELETE: Handler }
let forAgent: { GET: Handler; POST: Handler }

const as = (who: keyof typeof id) => Object.assign(caller, { id: id[who], isAIAgent: who === 'agent' })
async function call(handler: Handler, target: string, method: string, body?: unknown) {
  const response = await handler(
    new NextRequest('http://localhost/api/v1/comments', { method, ...(body ? { body: JSON.stringify(body) } : {}) }),
    { params: Promise.resolve({ id: target }) },
  )
  return { status: response.status, body: await response.json() }
}
const post = (body: object, task = taskId) => call(onTask.POST, task, 'POST', body)
const wire = (value: unknown) => JSON.parse(JSON.stringify(value))
const stored = async (commentId: string, include: Prisma.CommentInclude) =>
  wire(await prisma.comment.findUniqueOrThrow({ where: { id: commentId }, include }))
const sent = (type: string) => broadcast.mock.calls.filter(([, event]) => event.type === type)
const newTask = async (creator = id.owner, list = listId, overrides: Partial<Prisma.TaskCreateInput> = {}) =>
  (await prisma.task.create({ data: buildTaskCreate(creator, list, { title: `${prefix} task`, ...overrides }) })).id
const upload = async (uploadedBy: string) => (await prisma.secureFile.create({
  data: { blobUrl: `https://example.test/${prefix}/${Math.random()}`, originalName: 'a.png', mimeType: 'image/png', fileSize: 3, uploadedBy },
})).id

beforeAll(async () => {
  prisma = await connectAppPrisma()
  for (const name of ['owner', 'member', 'admin', 'projectMember', 'outsider', 'agent'] as const) {
    id[name] = (await prisma.user.create({
      data: buildUserCreate({ email: `${prefix}-${name}@example.test`, isAIAgent: name === 'agent' }),
    })).id
  }
  const project = await prisma.project.create({
    data: { name: `${prefix} project`, color: '#3b82f6', ownerId: id.owner, members: { create: { userId: id.projectMember, role: 'member' } } },
  })
  listId = (await prisma.taskList.create({
    data: buildListCreate(id.owner, {
      project: { connect: { id: project.id } },
      listMembers: { create: [{ userId: id.member, role: 'member' }, { userId: id.admin, role: 'admin' }] },
    }),
  })).id
  onTask = (await import('@/app/api/v1/tasks/[id]/comments/route')) as unknown as typeof onTask
  one = (await import('@/app/api/v1/comments/[id]/route')) as unknown as typeof one
  forAgent = (await import('@/app/api/v1/agent/tasks/[id]/comments/route')) as unknown as typeof forAgent
}, 60_000)

beforeEach(async () => {
  broadcast.mockClear()
  as('owner')
  taskId = await newTask()
})

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('POST /api/v1/tasks/:id/comments (ADEV-1723)', () => {
  it('saves the comment, answers the whole row and tells everyone on the list', async () => {
    as('member')
    const { status, body } = await post({ content: '  Hello  ', type: 'MARKDOWN' })
    expect(status).toBe(201)
    expect(body.comment).toMatchObject({ content: 'Hello', type: 'MARKDOWN', authorId: id.member, parentCommentId: null, secureFiles: [] })
    expect(body.comment).toEqual(await stored(body.comment.id, CREATED))

    const [[people, event]] = sent('comment_created')
    expect([...people].sort()).toEqual([id.owner, id.member, id.admin, id.projectMember].sort())
    expect(event.data.comment).toMatchObject({ id: body.comment.id, author: { id: id.member, isAIAgent: false } })
    expect(event.data.listIds).toEqual([listId])
  })

  it('keeps the date an offline client gives, the parent, and a file the author uploaded', async () => {
    const parent = (await post({ content: 'parent' })).body.comment.id
    const fileId = await upload(id.owner)
    const createdAt = '2026-05-01T10:00:00.123Z'
    const { body } = await post({ content: 'reply', parentCommentId: parent, createdAt, fileId })
    expect(body.comment).toMatchObject({ createdAt, parentCommentId: parent, secureFiles: [{ id: fileId, originalName: 'a.png', fileSize: 3 }] })
    expect(body.comment).toEqual(await stored(body.comment.id, CREATED))
  })

  it("does not take somebody else's file, and still saves the comment", async () => {
    const fileId = await upload(id.outsider)
    const { status, body } = await post({ content: 'mine now', fileId })
    expect(status).toBe(201)
    expect(body.comment.secureFiles).toEqual([])
    expect((await prisma.secureFile.findUniqueOrThrow({ where: { id: fileId } })).commentId).toBeNull()
  })

  it('answers a retry with the first comment', async () => {
    const clientRequestId = `${prefix}-retry`
    const first = await post({ content: 'once', clientRequestId })
    const again = await post({ content: 'twice', clientRequestId })
    expect([first.status, again.status]).toEqual([201, 200])
    expect(again.body).toMatchObject({ comment: first.body.comment, meta: { idempotent: true } })
    expect(sent('comment_created')).toHaveLength(1)
  })

  it('saves one comment when the same retry arrives many times at once', async () => {
    const clientRequestId = `${prefix}-race`
    const answers = await Promise.all(Array.from({ length: 6 }, () => post({ content: 'race', clientRequestId })))
    expect(new Set(answers.map(answer => answer.body.comment.id)).size).toBe(1)
    expect(answers.map(answer => answer.status).sort()).toEqual([200, 200, 200, 200, 200, 201])
    expect(await prisma.comment.count({ where: { taskId } })).toBe(1)
  })

  it("refuses a request id somebody else used, and does not show them that comment", async () => {
    const clientRequestId = `${prefix}-taken`
    await post({ content: 'secret', clientRequestId })
    as('member')
    const { status, body } = await post({ content: 'guess', clientRequestId })
    expect(status).toBe(409)
    expect(JSON.stringify(body)).not.toContain('secret')
  })

  it('lets a project member in, keeps an outsider out, and opens a collaborative public list', async () => {
    as('projectMember')
    expect((await post({ content: 'from the project' })).status).toBe(201)
    as('outsider')
    expect((await post({ content: 'from outside' })).status).toBe(404)
    expect((await post({ content: 'no task' }, 'no-such-task')).status).toBe(404)
    for (const [publicListType, status] of [['collaborative', 201], ['copy_only', 404]] as const) {
      const open = await prisma.taskList.create({ data: buildListCreate(id.owner, { privacy: 'PUBLIC', publicListType }) })
      expect((await post({ content: 'public' }, await newTask(id.owner, open.id))).status).toBe(status)
    }
  })
})

describe('GET /api/v1/tasks/:id/comments (ADEV-1723)', () => {
  it('lists every comment oldest first, whole rows, system comments too', async () => {
    const [first, second, third] = [3, 2, 1].map(hoursAgo => new Date(Date.now() - hoursAgo * 3_600_000))
    await prisma.comment.create({ data: { taskId, authorId: id.member, content: 'second', createdAt: second } })
    await prisma.comment.create({ data: { taskId, authorId: id.owner, content: 'first', createdAt: first } })
    await prisma.comment.create({ data: { taskId, authorId: null, content: 'third', createdAt: third, systemEventType: 'COMPLETED' } })
    const { status, body } = await call(onTask.GET, taskId, 'GET')
    expect(status).toBe(200)
    expect(body.comments.map((comment: { content: string }) => comment.content)).toEqual(['first', 'second', 'third'])
    expect(body.comments).toEqual(wire(await prisma.comment.findMany({ where: { taskId }, include: CREATED, orderBy: { createdAt: 'asc' } })))
    expect(body.meta).toMatchObject({ total: 3, truncated: false })
  })

  it('keeps the newest of a very long thread and says how many there are', async () => {
    const start = Date.parse('2026-05-01')
    await prisma.comment.createMany({
      data: Array.from({ length: TASK_COMMENTS_LIST_LIMIT + 2 }, (_, i) => ({
        taskId, authorId: id.owner, content: String(i), createdAt: new Date(start + i * 1000),
      })),
    })
    const { body } = await call(onTask.GET, taskId, 'GET')
    expect(body.comments).toHaveLength(TASK_COMMENTS_LIST_LIMIT)
    expect(body.comments[0].content).toBe('2')
    expect(body.comments.at(-1).content).toBe(String(TASK_COMMENTS_LIST_LIMIT + 1))
    expect(body.meta).toMatchObject({ total: TASK_COMMENTS_LIST_LIMIT + 2, truncated: true })
  })

  it('opens to a project member and a reader of a public list, and to nobody else', async () => {
    as('projectMember')
    expect((await call(onTask.GET, taskId, 'GET')).status).toBe(200)
    as('outsider')
    expect((await call(onTask.GET, taskId, 'GET')).status).toBe(404)
    const open = await prisma.taskList.create({ data: buildListCreate(id.owner, { privacy: 'PUBLIC', publicListType: 'copy_only' }) })
    expect((await call(onTask.GET, await newTask(id.owner, open.id), 'GET')).status).toBe(200)
  })
})

describe('/api/v1/comments/:id (ADEV-1723)', () => {
  const written = (authorId: string, content = 'before') =>
    prisma.comment.create({ data: { taskId, authorId, content, secureFiles: { create: {
      blobUrl: `https://example.test/${prefix}/${Math.random()}`, originalName: 'b.png', mimeType: 'image/png', fileSize: 4, uploadedBy: authorId,
    } } } })

  it('GET answers the row without its task, to people on the task only', async () => {
    const comment = await written(id.member)
    as('projectMember')
    const { status, body } = await call(one.GET, comment.id, 'GET')
    expect(status).toBe(200)
    expect(body.comment).toEqual(await stored(comment.id, ALONE))
    as('outsider')
    expect((await call(one.GET, comment.id, 'GET')).status).toBe(403)
    expect((await call(one.GET, 'no-such-comment', 'GET')).status).toBe(404)
  })

  it('PUT changes the text, moves updatedAt and tells everyone', async () => {
    const comment = await written(id.member)
    as('member')
    const { status, body } = await call(one.PUT, comment.id, 'PUT', { content: 'after' })
    expect(status).toBe(200)
    expect(body.comment).toMatchObject({ content: 'after', createdAt: comment.createdAt.toISOString() })
    expect(Date.parse(body.comment.updatedAt)).toBeGreaterThan(comment.updatedAt.getTime())
    expect(body.comment).toEqual(await stored(comment.id, EDITED))
    const [[people, event]] = sent('comment_updated')
    expect([...people].sort()).toEqual([id.owner, id.member, id.admin, id.projectMember].sort())
    expect(event.data.comment).toMatchObject({ id: comment.id, content: 'after' })
  })

  it('PUT is for the author only', async () => {
    const comment = await written(id.member)
    expect((await call(one.PUT, comment.id, 'PUT', { content: 'mine' })).status).toBe(403)
    expect((await call(one.PUT, 'no-such-comment', 'PUT', { content: 'mine' })).status).toBe(404)
    expect((await stored(comment.id, EDITED)).content).toBe('before')
  })

  it('DELETE takes the replies and files with it, for the author or a list admin', async () => {
    const comment = await written(id.member)
    await prisma.comment.create({ data: { taskId, authorId: id.owner, content: 'reply', parentCommentId: comment.id } })
    const kept = await written(id.owner, 'kept')
    as('projectMember')
    expect((await call(one.DELETE, comment.id, 'DELETE')).status).toBe(403)
    as('admin')
    expect((await call(one.DELETE, comment.id, 'DELETE')).status).toBe(200)
    expect(await prisma.comment.findMany({ where: { taskId }, select: { id: true } })).toEqual([{ id: kept.id }])
    expect(await prisma.secureFile.count({ where: { commentId: comment.id } })).toBe(0)
    expect(sent('comment_deleted')).toHaveLength(1)
    expect((await call(one.DELETE, comment.id, 'DELETE')).status).toBe(404)
  })

  it('an edit or a delete that finds the comment already gone fails, and tells nobody', async () => {
    const { deleteCommentWithSideEffects, updateCommentWithSideEffects } = await import('@/services/comment.service')
    const gone = {
      commentId: 'no-such-comment',
      task: { id: taskId, title: 'T', creatorId: id.owner, assigneeId: null, lists: [] },
    }
    await expect(updateCommentWithSideEffects({ ...gone, content: 'x', editor: { id: id.owner } })).rejects.toThrow()
    await expect(deleteCommentWithSideEffects({ ...gone, actor: { id: id.owner } })).rejects.toThrow()
    expect(broadcast).not.toHaveBeenCalled()
  })
})

describe('/api/v1/agent/tasks/:id/comments (ADEV-1723)', () => {
  beforeEach(async () => {
    taskId = await newTask(id.owner, listId, { assignee: { connect: { id: id.agent } } })
  })

  it('reads and writes the comments of its own task only', async () => {
    await post({ content: 'please' })
    as('agent')
    const { status, body } = await call(forAgent.POST, taskId, 'POST', { content: 'done' })
    expect(status).toBe(201)
    const row = await prisma.comment.findUniqueOrThrow({ where: { id: body.comment.id } })
    expect(row).toMatchObject({ taskId, authorId: id.agent, type: 'MARKDOWN', content: 'done' })

    const list = await call(forAgent.GET, taskId, 'GET')
    expect(list.body.comments).toMatchObject([
      { content: 'please', authorId: id.owner, isAgent: false },
      { id: row.id, content: 'done', authorId: id.agent, isAgent: true, createdAt: row.createdAt.toISOString() },
    ])
    const other = await newTask()
    expect((await call(forAgent.GET, other, 'GET')).status).toBe(404)
    expect((await call(forAgent.POST, other, 'POST', { content: 'hi' })).status).toBe(404)
  })

  it('stops after ten comments in a minute, counting only its own recent ones', async () => {
    const comment = (authorId: string, age: number) =>
      ({ taskId, authorId, content: 'x', createdAt: new Date(Date.now() - age) })
    await prisma.comment.createMany({
      data: [comment(id.owner, 0), comment(id.agent, 120_000), ...Array.from({ length: 9 }, () => comment(id.agent, 1000))],
    })
    as('agent')
    expect((await call(forAgent.POST, taskId, 'POST', { content: 'tenth' })).status).toBe(201)
    expect((await call(forAgent.POST, taskId, 'POST', { content: 'eleventh' })).status).toBe(429)
  })
})

describe('postCommentAs (ADEV-1723)', () => {
  it('posts for an agent with the file it uploaded, and says when there is no task', async () => {
    const { postCommentAs } = await import('@/services/post-comment-as')
    const fileId = await upload(id.agent)
    const result = await postCommentAs({ taskId, authorId: id.agent, content: 'report', fileId })
    if (!result.ok) throw new Error(result.error)
    expect(wire(result.comment)).toEqual(await stored(result.comment.id, CREATED))
    expect(result.comment.secureFiles.map(file => file.id)).toEqual([fileId])
    // The author is an agent, so it does not hear its own comment.
    expect([...sent('comment_created')[0][0]].sort()).toEqual([id.owner, id.member, id.admin, id.projectMember].sort())
    expect(await postCommentAs({ taskId: 'no-such-task', authorId: id.agent, content: 'x' }))
      .toEqual({ ok: false, error: 'Task not found' })
  })
})
