import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { hashMCPToken } from '@/lib/mcp-token'
import { setRealtimeBus } from '@/lib/realtime/bus'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { installTestSearchCore } from '@/tests/support/install-search-core'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1623, row G4 of docs/specs/PROJECT_MEMBERSHIP.md: a task is on L1 and L2, and somebody who is
 * only on L1 opens it without learning L2's name or who is on it. An edit that sends the lists they
 * can see leaves the task on L2. Real rows and the real routes; only signing in is replaced, and live
 * events are caught where they leave for each reader.
 */
const caller = vi.hoisted(() => ({ id: '' }))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: caller.id, source: 'oauth', scopes: ['*'], isAIAgent: false,
    user: { id: caller.id, email: 'caller@example.test', name: 'Caller', isAIAgent: false },
  })),
}))
vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => ({ user: { id: caller.id, email: 'caller@example.test', name: 'Caller' } })),
}))

const PEOPLE = ['owner', 'projectMember', 'guest', 'otherGuest', 'former', 'stranger', 'agent'] as const
type Person = (typeof PEOPLE)[number]

const prefix = runPrefix('twolists').toLowerCase()
const SEEN = `${prefix} seen`
const SECRET = `${prefix} secret`
const received: Array<{ to: string; type: string; body: string }> = []

let prisma: PrismaClient
const id = {} as Record<Person, string>
/** L1 and L2 are in one project. P1 and P2 are in none. `open` is public. */
let L1 = ''
let L2 = ''
let P1 = ''
let P2 = ''
let open = ''
let own = ''
let taskId = ''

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
  return text.replace(/\r\n /g, '')
}
const mcp = async (person: Person, operation: string, args: object = {}) =>
  call(person, (await import('@/app/api/mcp/operations/route')).POST, { body: { operation, args } })
const v1Task = () => import('@/app/api/v1/tasks/[id]/route')
const put = async (person: Person, task: string, body: object) =>
  call(person, (await v1Task()).PUT, { method: 'PUT', params: { id: task }, body })

const since = new Date(Date.now() - 60_000).toISOString()

/** Each answer that says which lists a task is on. */
const responses: Record<string, (person: Person) => Promise<string>> = {
  'GET v1 task': async p => call(p, (await v1Task()).GET, { params: { id: taskId } }),
  'PUT v1 task': async p => put(p, taskId, { description: `by ${p}` }),
  'GET v1 tasks': async p => call(p, (await import('@/app/api/v1/tasks/route')).GET, { url: '/x?includeComments=true' }),
  'GET v1 tasks of the list': async p => call(p, (await import('@/app/api/v1/tasks/route')).GET, { url: `/x?listId=${L1}` }),
  'GET v1 task comments': async p => call(p, (await import('@/app/api/v1/tasks/[id]/comments/route')).GET, { params: { id: taskId } }),
  'GET v1 search': async p => call(p, (await import('@/app/api/v1/search/route')).GET, { url: `/x?q=${prefix}` }),
  'GET v1 export': async p => call(p, (await import('@/app/api/v1/users/me/export/route')).GET),
  'GET v1 export as csv': async p => call(p, (await import('@/app/api/v1/users/me/export/route')).GET, { url: '/x?format=csv' }),
  'GET v1 reminders': async p => call(p, (await import('@/app/api/v1/reminders/route')).GET),
  'GET legacy reminders': async p => call(p, (await import('@/app/api/reminders/status/route')).GET),
  'GET legacy tasks': async p => call(p, (await import('@/app/api/tasks/route')).GET),
  'GET legacy list tasks': async p => call(p, (await import('@/app/api/lists/[id]/tasks/route')).GET, { params: { id: L1 } }),
  'legacy events poll': async p => call(p, (await import('@/app/api/events/poll/route')).POST, { body: { since } }),
  'calendar feed': async p => call(p, (await import('@/app/api/calendar/tasks.ics/route')).GET),
  'mobile MCP sync': async p => call(p, (await import('@/app/api/mcp/sync/route')).POST, { body: { accessToken: `${prefix}-token-${p}` } }),
  'MCP getListTasks': p => mcp(p, 'get_list_tasks', { listId: L1 }),
  'MCP getUserTasks': p => mcp(p, 'get_user_tasks'),
  'MCP getTaskDetails': p => mcp(p, 'get_task_details', { taskId }),
  'MCP getTaskComments': p => mcp(p, 'get_task_comments', { taskId }),
  "Astrid's view of somebody's open tasks": async p => JSON.stringify(
    await (await import('@/lib/tasks/my-open-tasks')).loadMyOpenTasks({ userId: id[p], timeZone: 'UTC' })),
}

const listsOf = async (task: string) =>
  (await prisma.task.findUniqueOrThrow({ where: { id: task }, select: { lists: { select: { id: true } } } })).lists.map(list => list.id).sort()
const newTask = async (listIds: string[], extra: object = {}) => (await prisma.task.create({
  data: {
    title: `${prefix} task`, creatorId: id.owner, assigneeId: id.guest,
    lists: { connect: listIds.map(listId => ({ id: listId })) }, ...extra,
  },
})).id
const heardBy = (person: Person, type: string) => vi.waitFor(() => {
  const mine = received.filter(event => event.to === id[person] && event.type === type)
  expect(mine.length, `${person} hears ${type}`).toBeGreaterThan(0)
  return mine.map(event => event.body).join('\n')
})
const secrets = () => [SECRET, L2, P2, id.otherGuest]
const expectNoSecret = (body: string, name: string) => {
  for (const secret of secrets()) expect(body, name).not.toContain(secret)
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
      data: buildUserCreate({ email: `${prefix}-${person.toLowerCase()}@example.test`, name: `The ${person}`, isAIAgent: person === 'agent' }),
    })).id
    await prisma.reminderSettings.create({ data: { userId: id[person], enableCalendarSync: true, calendarSyncType: 'all' } })
  }
  const project = { connect: { id: (await prisma.project.create({
    data: { name: `${prefix}-project`, color: '#3b82f6', ownerId: id.owner, members: { create: [{ userId: id.projectMember, role: 'member' }] } },
  })).id } }
  const list = async (name: string, guests: Person[], extra: object = {}, owner: Person = 'owner') => (await prisma.taskList.create({
    data: {
      ...buildListCreate(id[owner], extra), name,
      listMembers: { create: guests.map(guest => ({ userId: id[guest], role: 'member' })) },
    },
  })).id
  L1 = await list(SEEN, ['guest'], { project })
  L2 = await list(SECRET, ['otherGuest'], { project })
  P1 = await list(`${SEEN} outside`, ['guest'])
  P2 = await list(`${SECRET} outside`, ['otherGuest'])
  open = await list(`${prefix} public`, [], { privacy: 'PUBLIC' })
  own = await list(`${prefix} own`, [], {}, 'guest')

  taskId = await newTask([L1, L2], { dueDateTime: new Date(Date.now() + 86_400_000) })
  await prisma.comment.create({ data: { taskId, authorId: id.owner, content: 'hello' } })
  for (const person of ['guest', 'projectMember'] as const) {
    await prisma.reminderQueue.create({
      data: { taskId, userId: id[person], scheduledFor: new Date(Date.now() + 3_600_000), type: 'due_reminder' },
    })
    await prisma.mCPToken.create({ data: { token: hashMCPToken(`${prefix}-token-${person}`), userId: id[person], permissions: ['read'] } })
  }
}, 60_000)

beforeEach(() => { received.length = 0 })

afterAll(async () => {
  setRealtimeBus(undefined)
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('ADEV-1623 (G4): a task on two lists names only the ones its reader can open', () => {
  it.each(Object.keys(responses))('%s', async name => {
    expectNoSecret(await responses[name]('guest'), name)
  })

  it('still says which list they do see, and says both to somebody who can open both', async () => {
    for (const person of ['guest', 'projectMember'] as const) {
      const { task } = JSON.parse(await responses['GET v1 task'](person))
      const expected = person === 'guest' ? [L1] : [L1, L2].sort()
      expect([...task.listIds].sort(), person).toEqual(expected)
      expect(task.lists.map((list: { id: string }) => list.id).sort(), person).toEqual(expected)
    }
    for (const name of ['GET v1 tasks', 'GET v1 search', 'GET legacy tasks', 'MCP getTaskDetails']) {
      expect(await responses[name]('guest'), name).toContain(SEEN)
      expect(await responses[name]('projectMember'), name).toContain(SECRET)
    }
  })

  it('covers lists in no project', async () => {
    const task = await newTask([P1, P2])
    expectNoSecret(await call('guest', (await v1Task()).GET, { params: { id: task } }), 'outside a project')
  })

  it('names a public list to anybody, and not the private one beside it', async () => {
    const task = await newTask([open, L2])
    const seen = JSON.parse(await call('stranger', (await v1Task()).GET, { params: { id: task } })).task
    expect(seen.listIds).toEqual([open])
  })

  it('names no list to a creator who can open none of them, who still opens the task', async () => {
    const task = await newTask([L1, L2], { creatorId: id.former })
    const seen = JSON.parse(await call('former', (await v1Task()).GET, { params: { id: task } })).task
    expect(seen).toMatchObject({ id: task, lists: [], listIds: [] })
  })

  it('still gives an agent the list it was given work on without a seat there', async () => {
    const task = await newTask([L1], { assigneeId: id.agent })
    const seen = JSON.parse(await call('agent', (await v1Task()).GET, { params: { id: task } })).task
    expect(seen.listIds).toEqual([L1])
  })
})

describe('ADEV-1623: live events and comments say no more than the read does', () => {
  it('an edit, a comment and a deletion', async () => {
    const { createTaskWithSideEffects, updateTaskWithSideEffects, deleteTaskWithSideEffects } = await import('@/services/task.service')
    const { postCommentAs } = await import('@/services/post-comment-as')
    const made = await createTaskWithSideEffects({
      input: { title: `${prefix} live`, listIds: [L1, L2], assigneeId: null } as never,
      actorId: id.owner, actorName: 'Owner', platform: 'web' as never,
    })
    if (!made.ok) throw new Error(made.error)
    const live = (made.task as { id: string }).id
    // The web route adds flat copies of the list names to its events.
    await updateTaskWithSideEffects({
      taskId: live, actorId: id.owner, actorName: 'Owner', actorType: 'user', intent: { title: `${prefix} renamed` }, legacySsePayload: true,
    })
    await postCommentAs({ taskId: live, authorId: id.owner, content: 'one' })
    await deleteTaskWithSideEffects({ taskId: live, actorId: id.owner, actorName: 'Owner' })

    for (const type of ['task_created', 'task_updated', 'comment_created', 'task_deleted']) {
      const guest = await heardBy('guest', type)
      expectNoSecret(guest, type)
      expect(guest, type).toContain(SEEN)
      expect(await heardBy('projectMember', type), type).toContain(SECRET)
    }
  })

  it("Astrid's own comment about a list they cannot open", async () => {
    const task = await newTask([L1])
    await put('owner', task, { listIds: [L1, L2] })
    const comments = async (person: Person) =>
      call(person, (await import('@/app/api/v1/tasks/[id]/comments/route')).GET, { params: { id: task } })
    expect(await comments('projectMember')).toContain(SECRET)
    expectNoSecret(await comments('guest'), 'added')
    expect(await comments('guest')).toContain('added this to another list')
    // Taken off again, the comment is all that is left of it.
    await put('owner', task, { listIds: [L1, P1] })
    expectNoSecret(await comments('guest'), 'removed')
    expect(await comments('guest')).toContain(`${SEEN} outside`)
  })
})

describe('ADEV-1623: search does not confirm the name of a list they cannot open', () => {
  const found = async (person: Person, query: string): Promise<string[]> => {
    const url = `/x?limit=50&q=${encodeURIComponent(query)}`
    const { tasks } = JSON.parse(await call(person, (await import('@/app/api/v1/search/route')).GET, { url }))
    return tasks.map((task: { id: string }) => task.id)
  }

  it('by list name', async () => {
    expect(await found('guest', `list:"${SEEN}"`)).toContain(taskId)
    expect(await found('projectMember', `list:"${SECRET}"`)).toContain(taskId)
    expect(await found('guest', `list:"${SECRET}"`)).toEqual([])
  })

  it("by the words of Astrid's comment about it", async () => {
    // Lists in no project: in one, the address rule already leaves these comments out (ADEV-1600).
    const task = await newTask([P1])
    await put('owner', task, { listIds: [P1, P2] })
    expect(await found('guest', `${SECRET} outside`)).toEqual([])
    // Its other comments are still found.
    await prisma.comment.create({ data: { taskId: task, authorId: id.owner, content: `${prefix} findable` } })
    expect(await found('guest', `${prefix} findable`)).toEqual([task])
  })
})

describe('ADEV-1623: what Astrid sends somewhere else names no more either', () => {
  it("somebody's profile, for a task on a public list and a private one", async () => {
    await newTask([open, L2], { isPrivate: false })
    const profile = await call('stranger', (await import('@/app/api/v1/users/[userId]/profile/route')).GET, { params: { userId: id.owner } })
    expect(profile).toContain(`${prefix} public`)
    expectNoSecret(profile, 'profile')
  })

  it('a digest email', async () => {
    const { digestTasksFor } = await import('@/lib/digest-tasks')
    const task = { id: taskId, title: 'x', dueDateTime: null, isAllDay: false, lists: [{ id: L2, name: SECRET }, { id: L1, name: SEEN }] }
    expect((await digestTasksFor(id.guest, [task]))[0].listNames).toEqual([SEEN])
    expect((await digestTasksFor(id.projectMember, [task]))[0].listNames).toEqual([SECRET, SEEN])
  })

  it("an agent's webhook, with the instructions of the list its receiver can open", async () => {
    const { webhookPayloadFor } = await import('@/lib/webhooks/payload-people')
    const listRow = (listId: string, name: string) => ({ id: listId, name, description: `how ${name} works`, githubRepositoryId: `org/${listId}` })
    const sentTo = async (person: Person) => webhookPayloadFor(
      id[person], { task: { id: taskId }, mcp: {} } as never,
      { id: taskId, creatorId: id.owner, creator: null, lists: [listRow(L2, SECRET), listRow(L1, SEEN)] },
      repository => `repository ${repository}`,
    )
    const guest = await sentTo('guest')
    expect(guest.list).toMatchObject({ id: L1, name: SEEN, githubRepositoryId: `org/${L1}` })
    expect(guest.task.listId).toBe(L1)
    expectNoSecret(JSON.stringify(guest), 'webhook')
    expect((await sentTo('projectMember')).list.id).toBe(L2)
  })
})

describe('ADEV-1623: an edit keeps the lists its author cannot see', () => {
  it.each([
    ['sends back the lists they were shown', () => [L1], () => [L1, L2]],
    ['moves it to a list of their own', () => [own], () => [own, L2]],
    ['takes it off every list they see', () => [], () => [L2]],
    // An app that cached the task before this shipped still sends both.
    ['sends the hidden one too', () => [L1, L2], () => [L1, L2]],
  ])('on v1: %s', async (_name, sentIds, kept) => {
    const task = await newTask([L1, L2])
    const answer = await put('guest', task, { title: `${prefix} edited`, listIds: sentIds() })
    expectNoSecret(answer, 'the answer')
    expect(await listsOf(task)).toEqual(kept().sort())
  })

  it('through the update every other surface calls (MCP and the older routes)', async () => {
    const { updateTaskWithSideEffects } = await import('@/services/task.service')
    const task = await newTask([P1, P2])
    const result = await updateTaskWithSideEffects({ taskId: task, actorId: id.guest, actorType: 'agent', intent: { listIds: [P1] } })
    expect(result.ok).toBe(true)
    expect(await listsOf(task)).toEqual([P1, P2].sort())
  })

  it('an MCP edit leaves the lists alone', async () => {
    const task = await newTask([L1, L2])
    expectNoSecret(await mcp('guest', 'update_task', { taskUpdate: { taskId: task, title: 'x', listIds: [L1] } }), 'MCP')
    expect(await listsOf(task)).toEqual([L1, L2].sort())
  })

  it('still lets somebody who sees both take it off one', async () => {
    const task = await newTask([L1, L2])
    await put('projectMember', task, { listIds: [L1] })
    expect(await listsOf(task)).toEqual([L1])
  })

  it('still refuses to add a task to a list they cannot see', async () => {
    const task = await newTask([L1])
    caller.id = id.guest
    const response = await (await v1Task()).PUT(
      new NextRequest('http://localhost/x', { method: 'PUT', body: JSON.stringify({ listIds: [L1, L2] }) }),
      { params: Promise.resolve({ id: task }) },
    )
    expect(response.status).toBe(403)
    expect(await listsOf(task)).toEqual([L1])
  })
})
