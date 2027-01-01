/**
 * ADEV-1584, the access audit of docs/specs/PROJECT_MEMBERSHIP.md: the rows of the matrix that had no
 * server test. Section A cell by cell for all ten people, L4, L6, L7, M1 and G4, and the agents in a
 * project: L5, L6 and section H (ADEV-1683). Each name starts with its row. The other rows are in project-members-adev-1581, project-members-everywhere-adev-1580,
 * moved-task-leaves-old-list-adev-1589 (G3) and project-addresses-adev-1598 (G5, G6).
 *
 * Real rows, the real routes and, for L4, the real live stream. Only the signed-in person and the
 * flags are replaced.
 */
import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentEmail } from '@/lib/brand/agent-emails'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'
import { createPeople, createProject, request, TRANSPORTS, type Name, type Person, type World } from './support/project-people'

const caller = vi.hoisted(() => ({ userId: '', email: '' }))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: caller.userId, source: 'oauth', scopes: ['*'], isAIAgent: false,
    user: { id: caller.userId, email: caller.email, name: null, isAIAgent: false },
  })),
}))
vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => ({ user: { id: caller.userId, email: caller.email, name: null } })),
}))
vi.mock('@/lib/feature-flags', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/feature-flags')>()),
  isFeatureEnabled: vi.fn(async (key: string) => ['project_mode', 'project_members', 'public_lists'].includes(key)),
}))

/** The matrix's columns. PMLV is in the project and also has a read-only seat on L1. */
const EVERYONE = ['PO', 'PA', 'PM', 'LO', 'LA', 'LM', 'LV', 'PMLA', 'PMLV', 'X'] as const
type Who = (typeof EVERYONE)[number]
const IN_PROJECT: readonly Who[] = ['PO', 'PA', 'PM', 'PMLA', 'PMLV']
const ON_L1: readonly Who[] = EVERYONE.filter(who => who !== 'X')
/** Everybody but the guest whose only seat is read-only. */
const WRITE_L1: readonly Who[] = ON_L1.filter(who => who !== 'LV')
const MANAGE_L1: readonly Who[] = ['PO', 'PA', 'LO', 'LA', 'PMLA']

const prefix = runPrefix('accessmatrix').toLowerCase()
let prisma: PrismaClient
let people: World['people']
let pmlv: Person
/** The built-in Claude, nobody's own. One row per database, so it is not deleted here. */
let shared: Person
let world: World
/** Public and collaborative, PO's. */
let L4: string
/** A leftover status list, from before board columns stopped being lists. */
let S: string

/** AG is PM's own Claude, SH the shared one. */
type Agent = 'AG' | 'SH'
const person = (who: Who | Agent): Person => (who === 'PMLV' ? pmlv : who === 'SH' ? shared : people[who as Name])
const id = (who: Who | Agent) => person(who).id
function as(who: Who | Agent) {
  caller.userId = id(who)
  caller.email = person(who).email
}

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
/** Call a route the shared dispatcher does not serve. */
async function call(who: Who | Agent, load: Promise<Record<string, unknown>>, method: string, params: Record<string, string>, options: { query?: string; body?: object } = {}) {
  as(who)
  const response = await ((await load)[method] as Handler)(
    new NextRequest(`http://localhost/api${options.query ?? ''}`, {
      method, headers: { 'X-OAuth-Token': 'test' }, ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    }),
    { params: Promise.resolve(params) },
  )
  return { status: response.status, ok: response.ok, body: await response.json().catch(() => null) }
}
const tasksRoute = () => import('@/app/api/v1/tasks/route')
const taskRoute = () => import('@/app/api/v1/tasks/[id]/route')
const commentsRoute = () => import('@/app/api/v1/tasks/[id]/comments/route')

const newTask = async (listIds: string[], creator: Who = 'LO', title = 'task') =>
  (await prisma.task.create({
    data: { title: `${prefix} ${title}`, creatorId: id(creator), isPrivate: false, lists: { connect: listIds.map(listId => ({ id: listId })) } },
  })).id
const list = async (who: Who | Agent, listId: string) => { as(who); return request('GET', `/api/v1/lists/${listId}`) }
const readTask = (who: Who | Agent, taskId: string) => call(who, taskRoute(), 'GET', { id: taskId })
const rename = (who: Who | Agent,taskId: string) => call(who, taskRoute(), 'PUT', { id: taskId }, { body: { title: `${prefix} renamed` } })
const add = (who: Who, listId: string, body: object = {}) =>
  call(who, tasksRoute(), 'POST', {}, { body: { title: `${prefix} added`, listIds: [listId], ...body } })
const tasksOn = async (who: Who | Agent,listId: string) =>
  ((await call(who, tasksRoute(), 'GET', {}, { query: `?listId=${listId}&limit=1000` })).body.tasks as Array<{ id: string }>).map(task => task.id)

/** Ask the same question of all ten, and compare the whole row at once. */
async function row(ask: (who: Who) => Promise<boolean>): Promise<Who[]> {
  const yes: Who[] = []
  for (const who of EVERYONE) if (await ask(who)) yes.push(who)
  return yes
}

beforeAll(async () => {
  prisma = await connectAppPrisma()
  people = await createPeople(prisma, prefix)
  pmlv = await prisma.user.create({
    data: buildUserCreate({ email: `${prefix}-pmlv@example.test`, name: 'PMLV' }), select: { id: true, email: true },
  })
  shared = await prisma.user.upsert({
    where: { email: agentEmail('claude') },
    update: { isAIAgent: true, isActive: true },
    create: { email: agentEmail('claude'), name: 'Claude', isAIAgent: true, aiAgentType: 'claude_agent' },
    select: { id: true, email: true },
  })
}, 60_000)

beforeEach(async () => {
  world = await createProject(prisma, people, `${prefix} Launch`)
  await prisma.projectMember.create({ data: { projectId: world.projectId, userId: pmlv.id, role: 'member' } })
  await prisma.listMember.create({ data: { listId: world.L1, userId: pmlv.id, role: 'viewer' } })
  const project = { connect: { id: world.projectId } }
  L4 = (await prisma.taskList.create({
    data: buildListCreate(id('PO'), { name: 'Ideas', privacy: 'PUBLIC', publicListType: 'collaborative', project }),
  })).id
  S = (await prisma.taskList.create({ data: buildListCreate(id('PO'), { name: 'Old column', listType: 'status', project }) })).id
})

afterAll(async () => {
  if (!prisma) return
  await prisma.user.deleteMany({ where: { id: people?.AG?.id ?? '' } })
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('A. reaching L1 (ADEV-1584)', () => {
  it('A1 open it and read its tasks', async () => {
    const task = await newTask([world.L1])
    expect(await row(async who => (await list(who, world.L1)).ok)).toEqual(ON_L1)
    expect(await row(async who => (await tasksOn(who, world.L1)).includes(task))).toEqual(ON_L1)
    expect(await row(async who => (await readTask(who, task)).ok)).toEqual(ON_L1)
  })

  it('A2 add a task, and change somebody else\'s', async () => {
    const task = await newTask([world.L1])
    expect(await row(async who => (await add(who, world.L1)).ok)).toEqual(WRITE_L1)
    expect(await row(async who => (await rename(who, task)).ok)).toEqual(WRITE_L1)
  })

  it('A3 be assigned a task; a read-only seat may be, as today', async () => {
    expect(await row(async who => (await add('LO', world.L1, { assigneeId: id(who) })).ok)).toEqual(ON_L1)
  })

  it('A4 read and write its Messages; a read-only seat does neither, as today', async () => {
    const channels = () => import('@/app/api/v1/chat/channels/route')
    const messages = () => import('@/app/api/v1/chat/channels/[channelId]/messages/route')
    const channelId = (await call('LO', channels(), 'POST', {}, { body: { listId: world.L1 } })).body.channel.id as string
    expect(await row(async who => (await call(who, channels(), 'POST', {}, { body: { listId: world.L1 } })).ok)).toEqual(ON_L1)
    expect(await row(async who => (await call(who, messages(), 'POST', { channelId }, { body: { content: 'hello' } })).ok)).toEqual(WRITE_L1)
    expect(await row(async who => (await call(who, messages(), 'GET', { channelId })).ok)).toEqual(WRITE_L1)
  })

  it('A5 comment, and open attachments; a read-only seat does neither, as today', async () => {
    const task = await newTask([world.L1])
    const file = await prisma.secureFile.create({
      data: { blobUrl: `${prefix}-${task}`, originalName: 'a.png', mimeType: 'image/png', fileSize: 1, uploadedBy: id('LO'), taskId: task },
    })
    const files = () => import('@/app/api/secure-files/[fileId]/route')
    expect(await row(async who => (await call(who, commentsRoute(), 'POST', { id: task }, { body: { content: 'hi' } })).ok)).toEqual(WRITE_L1)
    expect(await row(async who => (await call(who, commentsRoute(), 'GET', { id: task })).ok)).toEqual(WRITE_L1)
    expect(await row(async who => (await call(who, files(), 'GET', { fileId: file.id }, { query: '?info=true' })).ok)).toEqual(WRITE_L1)
  })

  it('A6 change its settings', async () => {
    expect(await row(async who => {
      as(who)
      return (await request('PUT', `/api/v1/lists/${world.L1}`, { description: `by ${who}` })).ok
    })).toEqual(MANAGE_L1)
    expect((await prisma.taskList.findUniqueOrThrow({ where: { id: world.L1 } })).description).toBe('by PMLA')
  })

  it('A7 manage its own people', async () => {
    const role = async () => (await prisma.listMember.findUniqueOrThrow({ where: { listId_userId: { listId: world.L1, userId: id('LM') } } })).role
    expect(await row(async who => {
      await prisma.listMember.update({ where: { listId_userId: { listId: world.L1, userId: id('LM') } }, data: { role: 'member' } })
      as(who)
      // Not asked of LM about themselves: that is a role change of their own, refused the same way.
      const answer = await request('PUT', `/api/v1/lists/${world.L1}/members/${id('LM')}`, { role: 'admin' })
      expect(await role()).toBe(answer.ok ? 'admin' : 'member')
      return answer.ok
    })).toEqual(MANAGE_L1)
  })

  it('A8 only its owner deletes it', async () => {
    for (const who of EVERYONE.filter(who => who !== 'LO')) {
      as(who)
      expect((await request('DELETE', `/api/v1/lists/${world.L1}`)).ok, who).toBe(false)
    }
    expect(await prisma.taskList.count({ where: { id: world.L1 } })).toBe(1)
    as('LO')
    expect((await request('DELETE', `/api/v1/lists/${world.L1}`)).ok).toBe(true)
  })
})

describe('A. the rest of the project (ADEV-1584)', () => {
  it('A9 the sibling list, its tasks and its place in the list index', async () => {
    const task = await newTask([world.L2], 'PO')
    expect(await row(async who => (await list(who, world.L2)).ok)).toEqual(IN_PROJECT)
    expect(await row(async who => (await readTask(who, task)).ok)).toEqual(IN_PROJECT)
    expect(await row(async who => (await tasksOn(who, world.L2)).length > 0)).toEqual(IN_PROJECT)
    expect(await row(async who => { as(who); return JSON.stringify((await request('GET', '/api/v1/lists')).body).includes(world.L2) })).toEqual(IN_PROJECT)
  })

  it('A10 a list added to the project later', async () => {
    const later = (await prisma.taskList.create({ data: buildListCreate(id('PO'), { name: 'Later' }) })).id
    as('PO')
    expect((await request('PUT', `/api/v1/lists/${later}`, { projectId: world.projectId })).ok).toBe(true)
    expect(await row(async who => (await list(who, later)).ok)).toEqual(IN_PROJECT)
  })

  /** Who is told the board's custom column, by the project or by the list itself. */
  async function seesColumns() {
    await prisma.project.update({
      where: { id: world.projectId }, data: { customStates: [{ role: 'custom-review', name: 'Needs review', order: 1 }] },
    })
    return row(async who => {
      const own = await call(who, import('@/app/api/v1/projects/route'), 'GET', {})
      return JSON.stringify([own.body, (await list(who, world.L1)).body]).includes('Needs review')
    })
  }

  it('A11 the project sees the board\'s columns, and a stranger does not', async () => {
    const sees = await seesColumns()
    expect(sees).toEqual(expect.arrayContaining([...IN_PROJECT]))
    expect(sees).not.toContain('X')
  })

  it('A11 everybody on one list sees them too (ADEV-1624)', async () => {
    expect(await seesColumns()).toEqual(ON_L1)
  })

  it('A12 a sibling list\'s task that still sits on an old column', async () => {
    const task = await newTask([world.L2, S], 'PO')
    expect(await row(async who => (await readTask(who, task)).ok)).toEqual(IN_PROJECT)
    expect(await row(async who => (await rename(who, task)).ok)).toEqual(IN_PROJECT)
    expect(await row(async who => (await tasksOn(who, S)).includes(task))).toEqual(IN_PROJECT)
  })

  it('A13 a list outside the project is its owner\'s alone', async () => {
    const task = await newTask([world.L9])
    expect(await row(async who => (await list(who, world.L9)).ok)).toEqual(['LO'])
    expect(await row(async who => (await readTask(who, task)).ok)).toEqual(['LO'])
  })
})

describe('A. public lists in the project (ADEV-1584)', () => {
  it('A14 the copy-only list: everybody reads it, the project changes it', async () => {
    const task = await newTask([world.L3], 'PO')
    expect(await row(async who => (await list(who, world.L3)).ok)).toEqual([...EVERYONE])
    expect(await row(async who => (await readTask(who, task)).ok)).toEqual([...EVERYONE])
    expect(await row(async who => (await rename(who, task)).ok)).toEqual(IN_PROJECT)
    expect(await row(async who => (await add(who, world.L3)).ok)).toEqual(IN_PROJECT)
  })

  it('A15 the collaborative list: anybody adds, and a stranger changes only their own', async () => {
    const task = await newTask([L4], 'PO')
    const own = new Map<Who, string>()
    expect(await row(async who => {
      const made = await add(who, L4)
      if (made.ok) own.set(who, made.body.task.id)
      return made.ok
    })).toEqual([...EVERYONE])
    expect(await row(async who => (await rename(who, own.get(who)!)).ok)).toEqual([...EVERYONE])
    // The server takes a change from anybody with a role; a stranger has none.
    expect(await row(async who => (await rename(who, task)).ok)).toEqual(IN_PROJECT)
  })
})

/** A real connection to the live stream, and what arrives on it. */
async function listen(who: Who | Agent) {
  const { registerConnection, removeConnection } = await import('@/lib/sse-utils')
  const heard: Array<{ type: string; text: string }> = []
  const controller = {
    enqueue: (chunk: Uint8Array) => {
      const text = new TextDecoder().decode(chunk)
      heard.push({ type: JSON.parse(text.replace(/^data: /, '')).type, text })
    },
    close: () => {},
  }
  const connection = registerConnection(id(who), controller as never)
  return { heard, close: () => removeConnection(id(who), connection) }
}

const types = ({ heard }: { heard: Array<{ type: string }> }) => heard.map(event => event.type)

describe('D. losing access (ADEV-1584)', () => {
  it('L4 an open live connection hears nothing more from any list of the project', async () => {
    const [removed, stays] = [await listen('PM'), await listen('PMLV')]
    try {
      const [onL1, onL2] = [await newTask([world.L1]), await newTask([world.L2], 'PO')]
      expect((await rename('LO', onL1)).ok).toBe(true)
      // Some events leave after the answer does, so each is waited for.
      await vi.waitFor(() => expect(types(removed)).toContain('task_updated'))
      as('PO')
      expect((await TRANSPORTS.v1.remove(world.projectId, id('PM'))).ok).toBe(true)
      await vi.waitFor(() => expect(types(removed)).toContain('project_member_removed'))
      await vi.waitFor(() => expect(types(stays)).toContain('project_member_removed'))
      removed.heard.length = stays.heard.length = 0

      const channels = import('@/app/api/v1/chat/channels/route')
      const messages = import('@/app/api/v1/chat/channels/[channelId]/messages/route')
      const channelId = (await call('LO', channels, 'POST', {}, { body: { listId: world.L1 } })).body.channel.id
      for (const answer of [
        await rename('LO', onL1), await rename('PO', onL2), await add('PO', world.L2),
        await call('LO', commentsRoute(), 'POST', { id: onL1 }, { body: { content: 'after' } }),
        await call('LO', messages, 'POST', { channelId }, { body: { content: 'after' } }),
        await call('PO', taskRoute(), 'DELETE', { id: onL2 }),
      ]) expect(answer.ok).toBe(true)
      as('LO')
      expect((await request('PUT', `/api/v1/lists/${world.L1}`, { description: 'after' })).ok).toBe(true)

      // Every one of the changes went out, and none of them to somebody removed.
      await vi.waitFor(() => expect(types(stays)).toEqual(expect.arrayContaining(
        ['task_updated', 'task_created', 'comment_created', 'chat_message_created', 'task_deleted', 'list_updated'],
      )))
      expect(removed.heard).toEqual([])
    } finally {
      removed.close()
      stays.close()
    }
  })

  it('L6 the agent of somebody with a seat of their own stays there, and leaves the sibling', async () => {
    await prisma.user.update({ where: { id: id('AG') }, data: { agentOwnerId: id('PMLA'), aiAgentConfig: JSON.stringify({ registeredBy: id('PMLA') }) } })
    try {
      await prisma.listMember.createMany({ data: [world.L1, world.L2].map(listId => ({ listId, userId: id('AG'), role: 'member' })) })
      as('PA')
      expect((await TRANSPORTS.v1.remove(world.projectId, id('PMLA'))).ok).toBe(true)
      const seats = await prisma.listMember.findMany({ where: { userId: id('AG'), listId: { in: [world.L1, world.L2] } }, select: { listId: true } })
      expect(seats.map(seat => seat.listId)).toEqual([world.L1])
    } finally {
      await prisma.user.update({ where: { id: id('AG') }, data: { agentOwnerId: id('PM'), aiAgentConfig: JSON.stringify({ registeredBy: id('PM') }) } })
    }
  })

  it('L7 somebody removed still opens the task they made and the one they are assigned, and nothing else', async () => {
    const [made, given, other] = [await newTask([world.L1], 'PM'), await newTask([world.L2], 'PO'), await newTask([world.L2], 'PO')]
    await prisma.task.update({ where: { id: given }, data: { assigneeId: id('PM') } })
    as('PO')
    expect((await TRANSPORTS.v1.remove(world.projectId, id('PM'))).ok).toBe(true)
    expect((await readTask('PM', made)).ok).toBe(true)
    expect((await readTask('PM', given)).ok).toBe(true)
    expect((await readTask('PM', other)).ok).toBe(false)
    for (const listId of [world.L1, world.L2]) expect((await list('PM', listId)).ok).toBe(false)
  })

  // Found by the security review: an exception for tasks they already had, not for new ones.
  it('L7 somebody removed is not handed new tasks as a list\'s default assignee', async () => {
    as('PO')
    for (const listId of [world.L1, world.L2]) {
      expect((await request('PUT', `/api/v1/lists/${listId}`, { defaultAssigneeId: id('PM') })).ok).toBe(true)
    }
    expect((await add('PO', world.L2)).body.task.assigneeId).toBe(id('PM'))
    as('PO')
    expect((await TRANSPORTS.v1.remove(world.projectId, id('PM'))).ok).toBe(true)
    const lists = await prisma.taskList.findMany({ where: { id: { in: [world.L1, world.L2] } }, select: { defaultAssigneeId: true } })
    expect(lists.map(now => now.defaultAssigneeId)).toEqual(['unassigned', 'unassigned'])

    // However they left, a default who is not on the list gets nothing.
    await prisma.taskList.update({ where: { id: world.L2 }, data: { defaultAssigneeId: id('PM') } })
    const made = await add('PO', world.L2, { title: `${prefix} after` })
    expect(made.ok).toBe(true)
    expect(made.body.task.assigneeId).toBeNull()
    expect((await readTask('PM', made.body.task.id)).ok).toBe(false)
  })

  it('L7 a default assignee with a seat of their own stays the default', async () => {
    await prisma.taskList.updateMany({ where: { id: { in: [world.L1, world.L2] } }, data: { defaultAssigneeId: id('PMLA') } })
    as('PO')
    expect((await TRANSPORTS.v1.remove(world.projectId, id('PMLA'))).ok).toBe(true)
    const now = async (listId: string) => (await prisma.taskList.findUniqueOrThrow({ where: { id: listId } })).defaultAssigneeId
    expect([await now(world.L1), await now(world.L2)]).toEqual([id('PMLA'), 'unassigned'])
    expect((await add('LO', world.L1)).body.task.assigneeId).toBe(id('PMLA'))
  })
})

describe('F. invitations to a list or a task (ADEV-1584)', () => {
  const invite = (who: Who, body: object) => call(who, import('@/app/api/invitations/route'), 'POST', {}, { body })
  const accept = (who: Who, token: string) => call(who, import('@/app/api/invitations/[token]/route'), 'POST', { token })
  let count = 0
  /** An invitation `from` sent to X before anything else happened. */
  async function sentToX(from: Who, about: { listId: string } | { taskId: string }) {
    const token = `${prefix}-invite-${++count}`
    await prisma.invitation.create({
      data: {
        ...about, token, type: 'listId' in about ? 'LIST_SHARING' : 'TASK_ASSIGNMENT', role: 'member',
        email: people.X.email, senderId: id(from), expiresAt: new Date(Date.now() + 60_000),
      },
    })
    return token
  }

  it('A7 only somebody who manages a list\'s people invites to it', async () => {
    expect(await row(async who =>
      (await invite(who, { type: 'LIST_SHARING', listId: world.L1, email: `${prefix}-by-${who}@example.test`.toLowerCase() })).ok,
    )).toEqual(MANAGE_L1)
  })

  it('an invitation to a list ends with its sender\'s right to give it', async () => {
    const token = await sentToX('PA', { listId: world.L1 })
    as('PO')
    expect((await TRANSPORTS.v1.remove(world.projectId, id('PA'))).ok).toBe(true)
    expect((await accept('X', token)).status).toBe(410)
    expect((await list('X', world.L1)).ok).toBe(false)
    expect((await accept('X', await sentToX('LA', { listId: world.L1 }))).ok).toBe(true)
    expect((await list('X', world.L1)).ok).toBe(true)
  })

  it('an invitation to a task ends with its sender\'s access to it', async () => {
    const task = await newTask([world.L2], 'PO')
    const token = await sentToX('PM', { taskId: task })
    as('PO')
    expect((await TRANSPORTS.v1.remove(world.projectId, id('PM'))).ok).toBe(true)
    expect((await accept('X', token)).status).toBe(410)
    expect((await readTask('X', task)).ok).toBe(false)
    expect((await accept('X', await sentToX('PMLA', { taskId: task }))).ok).toBe(true)
    expect((await readTask('X', task)).ok).toBe(true)
  })
})

describe('E and G (ADEV-1584)', () => {
  it('M1 a list moved in gives its own people nothing else', async () => {
    await prisma.taskList.update({ where: { id: world.L9 }, data: { listMembers: { create: { userId: id('X'), role: 'member' } } } })
    // Somebody who manages both the list and the project has to move it.
    await prisma.listMember.create({ data: { listId: world.L9, userId: id('PO'), role: 'admin' } })
    as('PO')
    expect((await request('PUT', `/api/v1/lists/${world.L9}`, { projectId: world.projectId })).ok).toBe(true)
    expect((await list('PM', world.L9)).ok).toBe(true)
    expect((await list('X', world.L9)).ok).toBe(true)
    for (const listId of [world.L1, world.L2]) expect((await list('X', listId)).ok).toBe(false)
    as('X')
    expect((await TRANSPORTS.v1.see(world.projectId)).status).toBe(404)
  })

  /** What somebody only on L1 is answered about a task on both lists. */
  async function askAboutBoth() {
    const { installSearchQueryCore } = await import('@/lib/core-rules/search-query-core')
    installSearchQueryCore()
    const task = await newTask([world.L1, world.L2], 'LO', 'on both')
    const answers = {
      'the task': await readTask('LM', task),
      'the tasks of L1': await call('LM', tasksRoute(), 'GET', {}, { query: `?listId=${world.L1}` }),
      'all their tasks': await call('LM', tasksRoute(), 'GET', {}, { query: '?limit=1000' }),
      'their own change': await rename('LM', task),
      'search': await call('LM', import('@/app/api/v1/search/route'), 'GET', {}, { query: '?q=renamed' }),
    }
    return { task, answers }
  }

  it('G4 a task on both lists opens for a guest', async () => {
    const { task, answers } = await askAboutBoth()
    for (const [name, { ok, body }] of Object.entries(answers)) {
      expect(ok, name).toBe(true)
      expect(JSON.stringify(body).includes(task), name).toBe(true)
    }
  })

  it('G4 and the sibling list is not named (ADEV-1623)', async () => {
    const { answers } = await askAboutBoth()
    const naming = Object.entries(answers)
      .filter(([, { body }]) => ['Budget', world.L2].some(secret => JSON.stringify(body).includes(secret)))
      .map(([name]) => name)
    expect(naming).toEqual([])
  })
})

describe('H. agents in a project (ADEV-1683)', () => {
  const AGENTS = ['AG', 'SH'] as const
  const ADDED_BY = { AG: 'PM', SH: 'PA' } as const
  const bring = async (agent: Agent) => {
    as(ADDED_BY[agent])
    const answer = await TRANSPORTS.v1.add(world.projectId, { email: person(agent).email })
    expect(answer.ok, answer.error).toBe(true)
  }
  const takeOut = async (who: Who, out: Who | Agent) => {
    as(who)
    const answer = await TRANSPORTS.v1.remove(world.projectId, id(out))
    expect(answer.ok, answer.error).toBe(true)
  }
  const inProject = async (who: Who | Agent) =>
    (await prisma.projectMember.count({ where: { projectId: world.projectId, userId: id(who) } })) === 1
  const seat = (listId: string, who: Who | Agent, role = 'member') =>
    prisma.listMember.create({ data: { listId, userId: id(who), role } })
  const seatsOf = async (who: Who | Agent) =>
    (await prisma.listMember.findMany({ where: { userId: id(who), listId: { in: [world.L1, world.L2] } }, select: { listId: true } })).map(row => row.listId)
  /** A task the agent is working, as a claim leaves it. */
  const held = async (agent: Agent, listIds: string[]) => {
    const task = await newTask(listIds)
    await prisma.task.update({
      where: { id: task }, data: { assigneeId: id(agent), assigneeIds: [id(agent)], statusRole: 'doing', claimHolderId: id(agent) },
    })
    return task
  }
  const now = (task: string) => prisma.task.findUniqueOrThrow({ where: { id: task }, include: { comments: true } })
  async function expectGivenBack(task: string, agent: Agent) {
    const after = await now(task)
    expect(after).toMatchObject({ assigneeId: null, assigneeIds: [], statusRole: 'ready', claimHolderId: null })
    expect(after.comments.map(comment => comment.content)).toEqual([expect.stringContaining('is no longer on this list')])
    expect((await readTask(agent, task)).ok).toBe(false)
  }
  const ownAgent = (who: Who) => prisma.user.update({
    where: { id: id('AG') }, data: { agentOwnerId: id(who), aiAgentConfig: JSON.stringify({ registeredBy: id(who) }) },
  })

  it.each(AGENTS)('H1 %s opens and works on every list of the project, later ones too, and no other', async agent => {
    for (const listId of [world.L1, world.L2]) expect((await list(agent, listId)).ok).toBe(false)
    await bring(agent)
    const later = (await prisma.taskList.create({ data: buildListCreate(id('PO'), { name: 'Later' }) })).id
    as('PO')
    expect((await request('PUT', `/api/v1/lists/${later}`, { projectId: world.projectId })).ok).toBe(true)
    for (const listId of [world.L1, world.L2, later]) {
      const task = await newTask([listId], 'PO')
      expect((await list(agent, listId)).ok).toBe(true)
      expect(await tasksOn(agent, listId)).toContain(task)
      expect((await rename(agent, task)).ok).toBe(true)
      // A member: it changes tasks, not the list.
      expect((await request('PUT', `/api/v1/lists/${listId}`, { description: 'no' })).ok).toBe(false)
    }
    expect((await list(agent, world.L9)).ok).toBe(false)
    expect((await readTask(agent, await newTask([world.L9]))).ok).toBe(false)
  })

  it('H2 a roster marks each agent and says whose it is', async () => {
    for (const agent of AGENTS) await bring(agent)
    for (const who of ['PM', 'LM'] as const) {
      as(who)
      const rows = (await TRANSPORTS.v1.roster(world.L1)).body.projectMembers as Array<{ user: Record<string, unknown> }>
      const row = (of: Who | Agent) => rows.find(({ user }) => user.id === id(of))
      expect(row('AG')).toMatchObject({
        projectRole: 'member', role: 'member',
        user: {
          isAIAgent: true, email: person('AG').email,
          agent: { kind: 'claude', owner: { id: id('PM'), name: 'PM' }, isMine: who === 'PM' },
        },
      })
      expect(row('SH')?.user).toMatchObject({ isAIAgent: true, email: person('SH').email })
      expect(row('SH')?.user).not.toHaveProperty('agent')
      expect(row('PO')?.user.isAIAgent).toBe(false)
      // Rule R9: saying whose agent it is never gives a guest that person's address.
      if (who === 'LM') expect(JSON.stringify(rows)).not.toContain(people.PM.email)
    }
  })

  it('H2 the project\'s own people, and the projects list, say the same', async () => {
    for (const agent of AGENTS) await bring(agent)
    as('PO')
    const { members, canAddOwnAgent } = (await TRANSPORTS.v1.see(world.projectId)).body as {
      members: Array<{ user: { id: string; isAIAgent: boolean }; role: string }>; canAddOwnAgent: boolean
    }
    expect(canAddOwnAgent).toBe(true)
    expect(members.filter(({ user }) => user.isAIAgent).map(({ user, role }) => [user.id, role]))
      .toEqual([[id('AG'), 'member'], [id('SH'), 'member']])
    const { projects } = (await call('PO', import('@/app/api/v1/projects/route'), 'GET', {})).body as {
      projects: Array<{ id: string; members: Array<{ userId: string; user: object }> }>
    }
    const own = projects.find(project => project.id === world.projectId)?.members.find(member => member.userId === id('AG'))
    expect(own?.user).toMatchObject({ isAIAgent: true, agent: { owner: { id: id('PM') } } })
  })

  it.each(['PO', 'LO'] as const)('H2 %s makes it an admin of L1 only when its owner is one by a seat', async who => {
    await bring('AG')
    const promote = () => {
      as(who)
      return request('PUT', `/api/v1/lists/${world.L1}/members/${id('AG')}`, { role: 'admin' })
    }
    expect(await promote()).toMatchObject({ status: 403, code: 'AGENT_ADMIN_VIA_PROJECT' })
    // Managing L1 through the project is not enough: the seat would outlast it.
    const member = { projectId_userId: { projectId: world.projectId, userId: id('PM') } }
    await prisma.projectMember.update({ where: member, data: { role: 'admin' } })
    expect((await promote()).code).toBe('AGENT_ADMIN_VIA_PROJECT')
    expect(await seatsOf('AG')).toEqual([])
    await seat(world.L1, 'PM', 'admin')
    expect((await promote()).ok).toBe(true)
  })

  it('H2 it is not taken off one list of the project', async () => {
    await bring('AG')
    as('LO')
    expect(await request('DELETE', `/api/v1/lists/${world.L1}/members/${id('AG')}`)).toMatchObject({ status: 409, code: 'MEMBER_VIA_PROJECT' })
  })

  const givesWork = (listId: string) => row(async who => (await add(who, listId, { assigneeId: id('AG') })).ok)
  const choose = (who: Who, choice: string) => call(
    who, import('@/app/api/v1/custom-agents/agents/[id]/route'), 'PATCH', { id: id('AG') },
    { body: { projectWorkFrom: { [world.projectId]: choice } } },
  )

  it('H3 only its owner gives it work until they say otherwise, whatever anybody\'s role', async () => {
    await bring('AG')
    expect(await givesWork(world.L1)).toEqual(['PM'])
    expect(await givesWork(world.L2)).toEqual(['PM'])
    expect((await choose('PO', 'everyoneOnList')).status).toBe(404)
    expect((await choose('PM', 'everyoneOnList')).ok).toBe(true)
    expect(await givesWork(world.L1)).toEqual(WRITE_L1)
    expect(await givesWork(world.L2)).toEqual(IN_PROJECT)
    const { agents } = (await call('PM', import('@/app/api/v1/custom-agents/agents/route'), 'GET', {})).body as {
      agents: Array<{ id: string; projects: object[] }>
    }
    expect(agents.find(agent => agent.id === id('AG'))?.projects)
      .toContainEqual({ id: world.projectId, name: `${prefix} Launch`, workFrom: 'everyoneOnList' })
  })

  it('H3 a seat of its own keeps its own choice on that list, both ways', async () => {
    await bring('AG')
    await choose('PM', 'everyoneOnList')
    await seat(world.L1, 'AG')
    expect(await givesWork(world.L1)).toEqual(['PM'])
    expect(await givesWork(world.L2)).toEqual(IN_PROJECT)
    await choose('PM', 'onlyMe')
    await prisma.listMember.updateMany({ where: { listId: world.L1, userId: id('AG') }, data: { agentWorkFrom: 'everyoneOnList' } })
    expect(await givesWork(world.L1)).toEqual(WRITE_L1)
    expect(await givesWork(world.L2)).toEqual(['PM'])
  })

  it('H3 the picker offers it on a list it has no seat on, with the same answer', async () => {
    await bring('AG')
    const found = async (who: Who) => {
      as(who)
      const { users } = (await request('GET', `/api/v1/users/search?listIds=${world.L1}`)).body as { users: Array<{ id: string }> }
      return users.find(user => user.id === id('AG'))
    }
    expect(await found('PM')).toMatchObject({ isOnList: true, agent: { canAssign: true } })
    expect(await found('LO')).toMatchObject({ isOnList: true, agent: { canAssign: false } })
  })

  it.each(AGENTS)('H4 %s is queued, claims, comments and hears on a list it has no seat on', async agent => {
    await bring(agent)
    const task = await newTask([world.L2], 'PO')
    await prisma.task.update({ where: { id: task }, data: { assigneeId: id(agent), assigneeIds: [id(agent)], statusRole: 'ready' } })
    const { buildAgentQueue } = await import('@/lib/agent-queue')
    const { queue } = await buildAgentQueue({ agent: person(agent).email, userId: id(agent), listId: world.L2 })
    expect(queue.map(queued => queued.id)).toEqual([task])
    const { claimAgentTask } = await import('@/services/agent-task-claim.service')
    const claim = await claimAgentTask({
      taskId: task, userId: id(agent), agentId: id(agent), agentEmail: person(agent).email, action: 'claim',
    })
    expect(claim.outcome).toBe('claimed')
    expect((await call(agent, commentsRoute(), 'POST', { id: task }, { body: { content: 'on it' } })).ok).toBe(true)
    const live = await listen(agent)
    try {
      expect((await rename('PO', task)).ok).toBe(true)
      await vi.waitFor(() => expect(types(live)).toContain('task_updated'))
    } finally {
      live.close()
    }
  })

  it.each(AGENTS)('H5 %s taken out of the project gives back what it held there, and hears no more', async agent => {
    await bring(agent)
    const [task, elsewhere] = [await held(agent, [world.L2]), await held(agent, [world.L1, world.L2])]
    await seat(world.L1, agent)
    await prisma.taskList.update({ where: { id: world.L2 }, data: { defaultAssigneeId: id(agent) } })
    const live = await listen(agent)
    try {
      await takeOut('PO', agent)
      await expectGivenBack(task, agent)
      // It is on L1 by a seat of its own, so what is there too is still its to do.
      expect(await now(elsewhere)).toMatchObject({ assigneeId: id(agent), statusRole: 'doing' })
      expect([(await list(agent, world.L1)).ok, (await list(agent, world.L2)).ok]).toEqual([true, false])
      expect((await prisma.taskList.findUniqueOrThrow({ where: { id: world.L2 } })).defaultAssigneeId).toBe('unassigned')
      await vi.waitFor(() => expect(types(live)).toContain('project_member_removed'))
      live.heard.length = 0
      expect((await rename('PO', task)).ok).toBe(true)
      expect((await rename('PO', elsewhere)).ok).toBe(true)
      await vi.waitFor(() => expect(types(live)).toContain('task_updated'))
      expect(live.heard.filter(event => event.text.includes(task))).toEqual([])
    } finally {
      live.close()
    }
  })

  it.each(AGENTS)('H5 a list moved out is lost to %s, and one moved in is its to open', async agent => {
    await bring(agent)
    const task = await held(agent, [world.L1])
    as('LO')
    expect((await request('PUT', `/api/v1/lists/${world.L1}`, { projectId: null })).ok).toBe(true)
    await expectGivenBack(task, agent)
    await seat(world.L1, 'PO', 'admin')
    as('PO')
    expect((await request('PUT', `/api/v1/lists/${world.L1}`, { projectId: world.projectId })).ok).toBe(true)
    expect((await readTask(agent, task)).ok).toBe(true)
  })

  it('H5 a project that is deleted gives its agents\' work back', async () => {
    await bring('SH')
    const task = await held('SH', [world.L1])
    as('PO')
    expect((await request('DELETE', `/api/v1/projects/${world.projectId}`)).ok).toBe(true)
    await expectGivenBack(task, 'SH')
  })

  it('L5 somebody removed takes their own agent with them, seats and all, and nobody else\'s', async () => {
    for (const agent of AGENTS) await bring(agent)
    await seat(world.L1, 'AG')
    const [onL1, onL2, kept] = [await held('AG', [world.L1]), await held('AG', [world.L2]), await held('SH', [world.L2])]
    await takeOut('PA', 'PM')
    expect([await inProject('PM'), await inProject('AG'), await inProject('SH')]).toEqual([false, false, true])
    expect(await seatsOf('AG')).toEqual([])
    await expectGivenBack(onL1, 'AG')
    await expectGivenBack(onL2, 'AG')
    expect(await now(kept)).toMatchObject({ assigneeId: id('SH'), statusRole: 'doing' })
  })

  it('L5 somebody who leaves does too', async () => {
    await bring('AG')
    as('PM')
    expect((await request('POST', `/api/v1/projects/${world.projectId}/leave`)).ok).toBe(true)
    expect(await inProject('AG')).toBe(false)
    expect((await list('AG', world.L2)).ok).toBe(false)
  })

  it.each([true, false])('L6 its owner keeps L1 by a seat; its own seat there: %s', async hasSeat => {
    await ownAgent('PMLA')
    try {
      as('PMLA')
      expect((await TRANSPORTS.v1.add(world.projectId, { email: person('AG').email })).ok).toBe(true)
      if (hasSeat) await seat(world.L1, 'AG')
      await takeOut('PA', 'PMLA')
      expect(await inProject('AG')).toBe(false)
      expect([(await list('AG', world.L1)).ok, (await list('AG', world.L2)).ok]).toEqual([hasSeat, false])
    } finally {
      await ownAgent('PM')
    }
  })

  it('L5 a deleted account takes the agents out of its projects', async () => {
    const { deleteUserWithAgentSeats } = await import('@/services/departed-member-agents.service')
    const gone = await prisma.user.create({ data: buildUserCreate({ email: `${world.projectId}@example.test` }), select: { id: true } })
    const project = await prisma.project.create({
      data: { name: `${prefix} Gone`, color: '#3b82f6', ownerId: gone.id, members: { create: { userId: id('SH'), role: 'member' } } },
    })
    const outlives = buildListCreate(id('LO'), { name: 'Outlives', project: { connect: { id: project.id } } })
    const task = await held('SH', [(await prisma.taskList.create({ data: outlives })).id])
    await deleteUserWithAgentSeats(gone.id)
    await expectGivenBack(task, 'SH')
  })

  it('an agent turned Off leaves the projects that person owns, and no others', async () => {
    await bring('SH')
    const { removeAgentFromOwnedLists } = await import('@/lib/ai/agent-list-membership')
    await removeAgentFromOwnedLists({ id: id('PA') }, 'claude')
    expect(await inProject('SH')).toBe(true)
    await removeAgentFromOwnedLists({ id: id('PO') }, 'claude')
    expect(await inProject('SH')).toBe(false)
  })
})
