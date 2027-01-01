import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { hashMCPToken } from '@/lib/mcp-token'
import { setRealtimeBus } from '@/lib/realtime/bus'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { installTestSearchCore } from '@/tests/support/install-search-core'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1598, rule R9 of docs/specs/PROJECT_MEMBERSHIP.md: somebody on one list sees the names and
 * photos of the project's people, not their addresses. The roster keeps to it; this asks everything
 * else that carries a person. Real rows and the real routes; only signing in is replaced, and live
 * events are caught where they leave for each reader.
 */
const caller = vi.hoisted(() => ({ id: '', isAIAgent: false }))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: caller.id, source: 'oauth', scopes: ['*'], isAIAgent: caller.isAIAgent,
    user: { id: caller.id, email: 'caller@example.test', name: 'Caller', isAIAgent: caller.isAIAgent },
  })),
}))
vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => ({ user: { id: caller.id, email: 'caller@example.test', name: 'Caller' } })),
}))

const received: Array<{ to: string; type: string; body: string }> = []

/** `nameless` is in the project and has no name; `former` has left it; `seated` is in it and on L1 too. */
const PEOPLE = ['projectOwner', 'projectMember', 'nameless', 'former', 'seated', 'listOwner', 'guest'] as const
type Person = (typeof PEOPLE)[number]
const NOT_ON_L1: readonly Person[] = ['projectOwner', 'projectMember', 'nameless', 'former']

const prefix = runPrefix('addresses').toLowerCase()
const addressOf = (person: Person) => `${prefix}-${person.toLowerCase()}@example.test`
/** Whose address is anywhere in it. */
const addressesIn = (body: string) => PEOPLE.filter(person => body.includes(addressOf(person)))

let prisma: PrismaClient
const id = {} as Record<Person, string>
/** L1 is in the project, with an owner and a guest who are not. L9 is in no project. */
let L1 = ''
let L9 = ''
let taskId = ''
let outsideTaskId = ''
let commentId = ''
let channelId = ''
let messageId = ''
const tokenOf = (person: Person) => `${prefix}-token-${person}`

type Handler = (req: NextRequest, ctx: { params: Promise<unknown> }) => Promise<Response>
interface Ask { method?: string; url?: string; body?: object; params?: object }
async function call(person: Person, handler: unknown, { method, url = '/api', body, params = {} }: Ask = {}): Promise<string> {
  caller.id = id[person]
  const request = new NextRequest(`http://localhost${url}`, {
    method: method ?? (body ? 'POST' : 'GET'), ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const response = await (handler as Handler)(request, { params: Promise.resolve(params) })
  const text = await response.text()
  expect(response.status, text).toBeLessThan(300)
  // Prisma dates and folded calendar lines do not matter here; the addresses do.
  return text.replace(/\r\n /g, '')
}
const mcp = async (person: Person, operation: string, args: object = {}) =>
  call(person, (await import('@/app/api/mcp/operations/route')).POST, { body: { operation, args } })

const since = new Date(Date.now() - 60_000).toISOString()

/** Each response that carries people of L1, and whose address a guest may read in it. */
const responses: Record<string, (person: Person) => Promise<string>> = {
  'GET v1 tasks': async p => call(p, (await import('@/app/api/v1/tasks/route')).GET, { url: `/x?listId=${L1}&includeComments=true` }),
  'GET v1 task': async p => call(p, (await import('@/app/api/v1/tasks/[id]/route')).GET, { params: { id: taskId } }),
  'PUT v1 task': async p => call(p, (await import('@/app/api/v1/tasks/[id]/route')).PUT, { method: 'PUT', params: { id: taskId }, body: { description: `by ${p}` } }),
  'GET v1 task comments': async p => call(p, (await import('@/app/api/v1/tasks/[id]/comments/route')).GET, { params: { id: taskId } }),
  'GET v1 comment': async p => call(p, (await import('@/app/api/v1/comments/[id]/route')).GET, { params: { id: commentId } }),
  'GET v1 lists': async p => call(p, (await import('@/app/api/v1/lists/route')).GET),
  'GET v1 list': async p => call(p, (await import('@/app/api/v1/lists/[id]/route')).GET, { params: { id: L1 } }),
  'GET v1 Messages': async p => call(p, (await import('@/app/api/v1/chat/channels/[channelId]/messages/route')).GET, { params: { channelId } }),
  'GET v1 message': async p => call(p, (await import('@/app/api/v1/chat/messages/[id]/route')).GET, { params: { id: messageId } }),
  'GET v1 search': async p => call(p, (await import('@/app/api/v1/search/route')).GET, { url: `/x?q=${prefix}` }),
  'GET v1 export': async p => call(p, (await import('@/app/api/v1/users/me/export/route')).GET),
  'GET v1 export as csv': async p => call(p, (await import('@/app/api/v1/users/me/export/route')).GET, { url: '/x?format=csv' }),
  'GET legacy tasks': async p => call(p, (await import('@/app/api/tasks/route')).GET),
  'GET legacy lists': async p => call(p, (await import('@/app/api/lists/route')).GET),
  'GET legacy list tasks': async p => call(p, (await import('@/app/api/lists/[id]/tasks/route')).GET, { params: { id: L1 } }),
  'legacy events poll': async p => call(p, (await import('@/app/api/events/poll/route')).POST, { body: { since } }),
  'calendar feed': async p => call(p, (await import('@/app/api/calendar/tasks.ics/route')).GET),
  'mobile MCP sync': async p => call(p, (await import('@/app/api/mcp/sync/route')).POST, { body: { accessToken: tokenOf(p) } }),
  'MCP getSharedLists': p => mcp(p, 'get_shared_lists'),
  'MCP getListTasks': p => mcp(p, 'get_list_tasks', { listId: L1 }),
  'MCP getUserTasks': p => mcp(p, 'get_user_tasks'),
  'MCP getTaskDetails': p => mcp(p, 'get_task_details', { taskId }),
  'MCP getTaskComments': p => mcp(p, 'get_task_comments', { taskId }),
}

/** Which addresses a person was sent in events of this type. Senders do not wait for them to go out. */
async function heardBy(person: Person, type: string): Promise<Person[]> {
  const mine = await vi.waitFor(() => {
    const events = received.filter(event => event.to === id[person] && event.type === type)
    expect(events.length, `${person} hears ${type}`).toBeGreaterThan(0)
    return events
  })
  return addressesIn(mine.map(event => event.body).join('\n'))
}

beforeAll(async () => {
  prisma = await connectAppPrisma()
  installTestSearchCore()
  setRealtimeBus({
    kind: 'upstash',
    publish: async (userIds, event) => {
      for (const to of userIds) received.push({ to, type: event.type, body: JSON.stringify(event) })
    },
    subscribe: () => () => {},
    replaySince: async () => [],
    close: async () => {},
  })
  for (const person of PEOPLE) {
    id[person] = (await prisma.user.create({
      data: buildUserCreate({ email: addressOf(person), name: person === 'nameless' ? null : `The ${person}` }),
    })).id
    await prisma.reminderSettings.create({ data: { userId: id[person], enableCalendarSync: true, calendarSyncType: 'all' } })
  }
  const project = await prisma.project.create({
    data: {
      name: `${prefix}-project`, color: '#3b82f6', ownerId: id.projectOwner,
      members: { create: (['projectMember', 'nameless', 'seated'] as const).map(person => ({ userId: id[person], role: 'member' })) },
    },
  })
  L1 = (await prisma.taskList.create({
    data: buildListCreate(id.listOwner, {
      name: `${prefix} L1`,
      project: { connect: { id: project.id } },
      defaultAssigneeId: id.projectMember,
      listMembers: { create: [{ userId: id.guest, role: 'member' }, { userId: id.seated, role: 'member' }] },
    }),
  })).id
  L9 = (await prisma.taskList.create({
    data: buildListCreate(id.listOwner, {
      name: `${prefix} L9`,
      defaultAssigneeId: id.projectMember,
      listMembers: { create: [{ userId: id.guest, role: 'member' }] },
    }),
  })).id

  const comments = { create: (['projectMember', 'former', 'nameless', 'listOwner'] as const).map(person => ({ authorId: id[person], content: `from ${person}` })) }
  const task = (creator: Person, assignee: Person, listId: string) => prisma.task.create({
    data: { title: `${prefix} ${creator} for ${assignee}`, creatorId: id[creator], assigneeId: id[assignee], lists: { connect: { id: listId } }, comments },
    include: { comments: true },
  })
  const first = await task('projectMember', 'projectOwner', L1)
  taskId = first.id
  commentId = first.comments.find(comment => comment.authorId === id.projectMember)!.id
  // These reach a person's own feeds: the calendar, their tasks and their export.
  for (const person of ['guest', 'seated'] as const) {
    await task('nameless', person, L1)
    await task('listOwner', person, L1)
    await task(person, 'projectMember', L1)
  }
  outsideTaskId = (await task('former', 'projectMember', L9)).id

  const channel = await prisma.chatChannel.create({ data: { listId: L1 } })
  channelId = channel.id
  for (const person of ['listOwner', 'former', 'nameless', 'projectMember'] as const) {
    messageId = (await prisma.chatMessage.create({ data: { channelId, authorId: id[person], content: `from ${person}` } })).id
  }
  for (const person of ['guest', 'seated'] as const) {
    await prisma.mCPToken.create({ data: { token: hashMCPToken(tokenOf(person)), userId: id[person], permissions: ['read'] } })
  }
}, 60_000)

afterAll(async () => {
  setRealtimeBus(undefined)
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe("ADEV-1598: a guest is not sent the addresses of the project's people", () => {
  /** On L9, which is in no project, a guest reads what they always read. */
  const withoutL9 = (body: string) => {
    if (!body.startsWith('{') && !body.startsWith('[')) return body
    return JSON.stringify(JSON.parse(body, (_key, value) => {
      const onL9 = value && typeof value === 'object' && !Array.isArray(value) && (
        value.id === L9 || value.id === outsideTaskId || value.taskId === outsideTaskId || value.data?.taskId === outsideTaskId)
      return onL9 ? undefined : value
    }))
  }

  it.each(Object.keys(responses))('%s', async name => {
    const guest = addressesIn(withoutL9(await responses[name]('guest')))
    expect(guest.filter(person => NOT_ON_L1.includes(person))).toEqual([])
    // The project's own people read what they read before.
    const inProject = addressesIn(withoutL9(await responses[name]('seated')))
    if (name !== 'MCP getSharedLists' && name !== 'legacy events poll') {
      expect(inProject.filter(person => NOT_ON_L1.includes(person)).length, name).toBeGreaterThan(0)
    }
  })

  it('still sends a guest the addresses of the people on the list with them, and everybody by name', async () => {
    for (const name of ['GET v1 tasks', 'GET v1 task comments', 'GET v1 Messages', 'GET legacy lists', 'MCP getTaskComments']) {
      expect(addressesIn(await responses[name]('guest')), name).toContain('listOwner')
    }
    const comments = JSON.parse(await responses['GET v1 task comments']('guest')).comments as Array<{ author: Record<string, unknown> }>
    const author = comments.find(comment => comment.author.id === id.projectMember)!.author
    expect(author).toMatchObject({ id: id.projectMember, name: 'The projectMember' })
    expect(author).not.toHaveProperty('email')
  })

  it('changes nothing on a list outside every project', async () => {
    const { GET } = await import('@/app/api/v1/tasks/[id]/route')
    expect(addressesIn(await call('guest', GET, { params: { id: outsideTaskId } }))).toEqual(expect.arrayContaining(['former', 'projectMember']))
    const list = await call('guest', (await import('@/app/api/v1/lists/[id]/route')).GET, { params: { id: L9 } })
    expect(addressesIn(list)).toContain('projectMember')
  })

  it("answers an agent on the list the way it answers a person", async () => {
    caller.isAIAgent = true
    try {
      const { GET } = await import('@/app/api/v1/agent/tasks/route')
      const { GET: comments } = await import('@/app/api/v1/agent/tasks/[id]/comments/route')
      const mine = await prisma.task.findFirstOrThrow({ where: { assigneeId: id.guest, creatorId: id.nameless } })
      for (const body of [await call('guest', GET), await call('guest', comments, { params: { id: mine.id } })]) {
        expect(addressesIn(body).filter(person => NOT_ON_L1.includes(person))).toEqual([])
      }
    } finally {
      caller.isAIAgent = false
    }
  })
})

describe('ADEV-1598: live events say no more than the read does', () => {
  it('a task and its comments', async () => {
    const { createTaskWithSideEffects, updateTaskWithSideEffects } = await import('@/services/task.service')
    const { postCommentAs } = await import('@/services/post-comment-as')
    const made = await createTaskWithSideEffects({
      input: { title: `${prefix} live`, listIds: [L1], assigneeId: null } as never,
      actorId: id.nameless, actorName: addressOf('nameless'), platform: 'web' as never,
    })
    if (!made.ok) throw new Error(made.error)
    const live = (made.task as { id: string }).id
    const updated = await updateTaskWithSideEffects({
      taskId: live, actorId: id.nameless, actorName: addressOf('nameless'), actorType: 'user', intent: { title: `${prefix} renamed` },
    })
    expect(updated.ok).toBe(true)
    const comment = await postCommentAs({ taskId: live, authorId: id.nameless, content: 'one' })
    if (!comment.ok) throw new Error(comment.error)

    for (const type of ['task_created', 'task_updated', 'comment_created']) {
      expect((await heardBy('guest', type)).filter(person => NOT_ON_L1.includes(person)), type).toEqual([])
      expect(await heardBy('seated', type), type).toContain('nameless')
    }
  })

  it("a list's default assignee", async () => {
    await call('listOwner', (await import('@/app/api/v1/lists/[id]/route')).PUT, { method: 'PUT', params: { id: L1 }, body: { description: 'changed' } })
    expect((await heardBy('guest', 'list_updated')).filter(person => NOT_ON_L1.includes(person))).toEqual([])
    expect(await heardBy('seated', 'list_updated')).toContain('projectMember')
  })

  it('a message', async () => {
    const { broadcastToUsers } = await import('@/lib/sse-utils')
    const author = { id: id.projectMember, name: 'The projectMember', email: addressOf('projectMember') }
    received.length = 0
    await broadcastToUsers([id.guest, id.seated, id.listOwner], {
      type: 'chat_message_created', timestamp: since, data: { channelId, message: { id: 'm', channelId, author } },
    } as never)
    expect(received).toHaveLength(3)
    expect(await heardBy('guest', 'chat_message_created')).toEqual([])
    expect(await heardBy('listOwner', 'chat_message_created')).toEqual([])
    expect(await heardBy('seated', 'chat_message_created')).toEqual(['projectMember'])
  })
})
