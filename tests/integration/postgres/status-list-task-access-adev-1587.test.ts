import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { addComment, getTaskComments } from '@/app/api/mcp/operations/handlers/comment-operations'
import { getListTasks, getTaskDetails, updateTask } from '@/app/api/mcp/operations/handlers/task-operations'
import { requireTaskAccess, requireTaskReadAccess } from '@/lib/api-auth-middleware'
import { installSearchQueryCore } from '@/lib/core-rules/search-query-core'
import { HANDOFF_REQUEST_EVENT, loadRequestedFrom } from '@/lib/handoff-origin'
import { listVisibilityWhere } from '@/lib/list-permissions'
import { hashMCPToken } from '@/lib/mcp-token'
import { loadListAgentRoster } from '@/services/agent-presence.service'
import { findReadableIds } from '@/services/sync-existence.service'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * Regression for ADEV-1587. A board's old status list (`listType: 'status'`) is shown to anyone on
 * one of the project's lists. A task that still carries one was therefore readable AND writable by
 * a guest of a sibling list. Real rows, through the routes; only authentication is replaced.
 */
let currentUserId = ''
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: currentUserId, source: 'oauth', scopes: ['*'], isAIAgent: false,
    user: { id: currentUserId, email: 'caller@example.test', name: 'Caller', isAIAgent: false },
  })),
}))
vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => ({ user: { id: currentUserId } })),
}))

const prefix = runPrefix('status-access')
const word = `needle${process.pid}x${Date.now()}`
let prisma: PrismaClient

const ROLES = ['owner', 'guest', 'viewer', 'projectMember', 'memberOfB', 'stranger'] as const
type Role = (typeof ROLES)[number]
const id = {} as Record<Role, string>
let listA: string
let listB: string
let statusList: string
let labelList: string
let taskA: string
let taskB: string
let labelled: string
let handedOff: string
let fileId: string

beforeAll(async () => {
  installSearchQueryCore()
  prisma = await connectAppPrisma()
  for (const role of ROLES) {
    id[role] = (await prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${role}@example.test` }) })).id
  }
  const project = await prisma.project.create({
    data: {
      name: `${prefix}-project`, color: '#3b82f6', ownerId: id.owner,
      members: { create: { userId: id.projectMember, role: 'member' } },
    },
  })
  const inProject = { project: { connect: { id: project.id } } }
  const createList = async (overrides: Parameters<typeof buildListCreate>[1]) =>
    (await prisma.taskList.create({ data: buildListCreate(id.owner, overrides) })).id
  listA = await createList({
    ...inProject,
    listMembers: { create: [{ userId: id.guest, role: 'member' }, { userId: id.viewer, role: 'viewer' }] },
  })
  listB = await createList({ ...inProject, listMembers: { create: { userId: id.memberOfB, role: 'member' } } })
  statusList = await createList({ ...inProject, listType: 'status' })
  // A GitHub label carried by tasks of both lists: seeing it is not seeing each task on it either.
  labelList = await createList({ listType: 'label', remoteNodeId: `${prefix}-label` })

  const createTask = async (name: string, ...lists: string[]) =>
    (await prisma.task.create({
      data: buildTaskCreate(id.owner, lists[0], {
        title: `${prefix} ${word} ${name}`, isPrivate: false, lists: { connect: lists.map(listId => ({ id: listId })) },
      }),
    })).id
  taskA = await createTask('A', listA, statusList, labelList)
  taskB = await createTask('B', listB, statusList)
  labelled = await createTask('labelled', listB, labelList)

  await prisma.comment.create({ data: { content: 'secret remark', taskId: taskB, authorId: id.owner } })
  fileId = (await prisma.secureFile.create({
    data: {
      blobUrl: `https://example.test/${prefix}.png`, originalName: 'secret.png', mimeType: 'image/png',
      fileSize: 1, uploadedBy: id.owner, taskId: taskB,
    },
  })).id

  // Task B asked for something from another task, on the guest's own list.
  handedOff = await createTask('handed off', listA)
  await prisma.comment.create({ data: { content: 'asked', taskId: handedOff, systemEventType: HANDOFF_REQUEST_EVENT } })
  await prisma.taskDependency.create({ data: { blockingTaskId: handedOff, blockedTaskId: taskB } })
}, 60_000)

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
interface CallOptions { method?: string; body?: object; params?: Record<string, string> }

async function call(role: Role, handler: unknown, path: string, options: CallOptions = {}) {
  currentUserId = id[role]
  const response = await (handler as Handler)(
    new NextRequest(`http://localhost${path}`, {
      method: options.method ?? 'GET',
      headers: { 'X-OAuth-Token': 'test' },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    }),
    { params: Promise.resolve(options.params ?? {}) },
  )
  return { status: response.status, body: await response.json().catch(() => null) }
}

/** Which of this suite's three tasks an answer holds. */
const names = (tasks: Array<{ id: string }>) => {
  const held = new Set(tasks.map(task => task.id))
  return Object.entries({ A: taskA, B: taskB, labelled }).filter(([, taskId]) => held.has(taskId)).map(([name]) => name)
}

async function listed(role: Role, query: string) {
  const { GET } = await import('@/app/api/v1/tasks/route')
  return names((await call(role, GET, `/api/v1/tasks?limit=1000${query}`)).body.tasks)
}

async function found(role: Role) {
  const { GET } = await import('@/app/api/v1/search/route')
  return names((await call(role, GET, `/api/v1/search?q=${word}`)).body.tasks)
}

async function polled(role: Role) {
  const { POST } = await import('@/app/api/events/poll/route')
  const { body } = await call(role, POST, '/api/events/poll', { method: 'POST', body: { since: new Date(0).toISOString() } })
  return {
    tasks: names(body.map((event: { data: { taskId: string } }) => ({ id: event.data.taskId }))),
    text: JSON.stringify(body),
  }
}

async function mcpSynced(role: Role) {
  const accessToken = `${prefix}-${role}-${Math.random()}`
  await prisma.mCPToken.create({ data: { token: hashMCPToken(accessToken), userId: id[role], permissions: ['read'] } })
  const { POST } = await import('@/app/api/mcp/sync/route')
  const { body } = await call(role, POST, '/api/mcp/sync', { method: 'POST', body: { accessToken } })
  return { tasks: names(body.tasks.created), lists: body.lists.created.map((list: { id: string }) => list.id) as string[] }
}

const REFUSED = /access denied/i
const since = `&updatedSince=${encodeURIComponent(new Date(0).toISOString())}`

describe.each(['guest', 'viewer'] as const)('ADEV-1587: a %s of list A and a task of list B on an old status list', role => {
  it('may not open it, one at a time or in a batch', async () => {
    await expect(requireTaskReadAccess(id[role], taskB)).rejects.toThrow(REFUSED)
    expect((await findReadableIds(id[role], { taskIds: [taskA, taskB], listIds: [] })).taskIds).toEqual([taskA])
    const { GET } = await import('@/app/api/v1/tasks/[id]/route')
    expect((await call(role, GET, `/api/v1/tasks/${taskB}`, { params: { id: taskB } })).status).toBe(403)
  })

  it('is not sent it by the task list or its delta sync', async () => {
    expect(await listed(role, '')).toEqual(['A'])
    expect(await listed(role, since)).toEqual(['A'])
    expect(await listed(role, `&listId=${statusList}`)).not.toContain('B')
  })

  it('does not find it in search', async () => {
    expect(await found(role)).toEqual(['A'])
  })

  it('does not hear about it from event polling', async () => {
    const heard = await polled(role)
    expect(heard.tasks).toEqual(['A'])
    expect(heard.text).not.toContain('secret remark')
  })

  it('is not sent it by MCP sync', async () => {
    expect((await mcpSynced(role)).tasks).toEqual(['A'])
  })

  it('may not change or delete it', async () => {
    await expect(requireTaskAccess(id[role], taskB)).rejects.toThrow(REFUSED)
    const { PUT, DELETE } = await import('@/app/api/v1/tasks/[id]/route')
    const params = { id: taskB }
    const put = await call(role, PUT, `/api/v1/tasks/${taskB}`, { method: 'PUT', body: { title: 'Taken over' }, params })
    expect(put.status).toBe(403)
    expect((await call(role, DELETE, `/api/v1/tasks/${taskB}`, { method: 'DELETE', params })).status).toBe(403)
    expect((await prisma.task.findUniqueOrThrow({ where: { id: taskB } })).title).toContain(word)
  })

  it('may not read or write its comments', async () => {
    const { GET, POST } = await import('@/app/api/v1/tasks/[id]/comments/route')
    const path = `/api/v1/tasks/${taskB}/comments`
    const params = { id: taskB }
    // This route answers a task the caller may not see as one that is not there.
    const read = await call(role, GET, path, { params })
    expect(read.status).toBe(404)
    expect(JSON.stringify(read.body)).not.toContain('secret remark')
    const write = await call(role, POST, path, { method: 'POST', body: { content: 'hello' }, params })
    expect([403, 404]).toContain(write.status)
    expect(await prisma.comment.count({ where: { taskId: taskB, content: 'hello' } })).toBe(0)
  })

  it('may not open its attachments', async () => {
    const { GET } = await import('@/app/api/secure-files/[fileId]/route')
    expect((await call(role, GET, `/api/v1/secure-files/${fileId}?info=true`, { params: { fileId } })).status).toBe(403)
  })

  it('may not read it through the MCP operations', async () => {
    await expect(getTaskDetails('', taskB, id[role])).rejects.toThrow(REFUSED)
    await expect(getTaskComments('', taskB, id[role])).rejects.toThrow(REFUSED)
    await expect(getListTasks('', statusList, id[role])).rejects.toThrow(REFUSED)
  })

  it('may not write to it through the MCP operations', async () => {
    await expect(addComment('', taskB, { content: 'hello' }, { userId: id[role], source: 'session' })).rejects.toThrow(REFUSED)
    await expect(updateTask('', taskB, { title: 'Taken over' }, id[role])).rejects.toThrow(REFUSED)
  })

  it('is not told its title by a handoff', async () => {
    expect((await loadRequestedFrom([handedOff], id[role])).get(handedOff)).toMatchObject({ taskId: null, title: null })
  })

  it('is not told what an agent holds through the status list', async () => {
    expect(await loadListAgentRoster(statusList, id[role])).toBeNull()
  })
})

describe('ADEV-1587: what keeps working', () => {
  it.each(['guest', 'viewer'] as const)('a %s still sees the columns and their own list\'s task', async role => {
    const visible = await prisma.taskList.findMany({
      where: { id: { in: [listA, listB, statusList] }, ...listVisibilityWhere(id[role], { includePublic: false }) },
      select: { id: true },
    })
    expect(new Set(visible.map(list => list.id))).toEqual(new Set([listA, statusList]))
    expect((await mcpSynced(role)).lists).toEqual(expect.arrayContaining([listA, statusList]))
    await expect(requireTaskReadAccess(id[role], taskA)).resolves.toBeUndefined()
    await expect(getTaskDetails('', taskA, id[role])).resolves.toBeTruthy()
  })

  it('a guest may still change their own list\'s task; a read-only seat still may not', async () => {
    await expect(requireTaskAccess(id.guest, taskA)).resolves.toBeUndefined()
    await expect(requireTaskAccess(id.viewer, taskA)).rejects.toThrow(REFUSED)
  })

  it.each(['owner', 'projectMember'] as const)('the project\'s %s still reaches both lists\' tasks', async role => {
    for (const taskId of [taskA, taskB]) {
      await expect(requireTaskReadAccess(id[role], taskId)).resolves.toBeUndefined()
      await expect(requireTaskAccess(id[role], taskId)).resolves.toBeUndefined()
    }
    const answers = [
      await listed(role, ''),
      await listed(role, `&listId=${statusList}`),
      await found(role),
      (await mcpSynced(role)).tasks,
    ]
    for (const answer of answers) expect(answer).toEqual(expect.arrayContaining(['A', 'B']))
    expect((await loadRequestedFrom([handedOff], id[role])).get(handedOff)).toMatchObject({ taskId: taskB })
    expect(await loadListAgentRoster(statusList, id[role])).not.toBeNull()
  })

  it('someone on list B still opens its task', async () => {
    await expect(requireTaskAccess(id.memberOfB, taskB)).resolves.toBeUndefined()
    expect(await found('memberOfB')).toContain('B')
  })

  it('a stranger reaches none of it', async () => {
    expect(await listed('stranger', '')).toEqual([])
    expect(await found('stranger')).toEqual([])
  })
})
