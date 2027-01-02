/**
 * ADEV-1414: two people who share a first name, each with a Claude on one list. Their agents read
 * alike in `User.name`, which is made without a list, so every answer that names an agent on that
 * list has to tell them apart. On a real Postgres, through the routes the apps call.
 */
import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { customAgentEmail } from '@/lib/brand/agent-emails'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

const caller = vi.hoisted(() => ({ userId: '', email: '' }))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: caller.userId, source: 'oauth', scopes: ['*'], isAIAgent: false,
    user: { id: caller.userId, email: caller.email, name: null, isAIAgent: false },
  })),
}))
const sent = vi.hoisted(() => [] as Array<{ type: string; data: any }>)
vi.mock('@/lib/sse-utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/sse-utils')>()),
  broadcastToUsers: vi.fn(async (_ids: string[], event: { type: string; data: any }) => { sent.push(event) }),
}))

const PARIS = "Jon Paris's Claude"
const SMITH = "Jon Smith's Claude"
const ALONE = "Jon's Claude"

let prisma: PrismaClient
const prefix = runPrefix('agents-apart')
const agentIds: string[] = []

interface Row { id: string; email: string }
let paris: Row
let smith: Row
let parisClaude: Row
let smithClaude: Row
let nightShift: Row
let shared = ''
let parisOnly = ''
let parisTask = ''
let smithTask = ''
let aloneTask = ''

async function person(name: string): Promise<Row> {
  const email = `${prefix}-${name.toLowerCase().replace(' ', '-')}@example.test`
  return prisma.user.create({ data: { email, name }, select: { id: true, email: true } })
}

async function claudeOf(owner: Row, slug: string, chosen?: string): Promise<Row> {
  const agent = await prisma.user.create({
    data: {
      email: customAgentEmail(`claude-${prefix}-${slug}`.toLowerCase()), name: chosen ?? ALONE,
      isAIAgent: true, aiAgentType: 'openclaw_worker',
      agentOwnerId: owner.id, agentKind: 'claude', agentChosenName: chosen ?? null,
      aiAgentConfig: JSON.stringify({ registeredBy: owner.id }),
    },
    select: { id: true, email: true },
  })
  agentIds.push(agent.id)
  return agent
}

const newTask = async (listId: string, assignee: Row, title: string) =>
  (await prisma.task.create({
    data: {
      title: `${prefix}-${title}`, creatorId: paris.id, assigneeId: assignee.id, assigneeIds: [assignee.id], isPrivate: false,
      lists: { connect: { id: listId } },
      comments: { create: { authorId: assignee.id, content: 'On it' } },
    },
  })).id

const request = (path: string, method = 'GET', body?: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: 'Bearer test' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
const at = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) }) as never
const read = async (response: Response) => {
  expect(response.status).toBeLessThan(300)
  return response.json() as Promise<any>
}

beforeAll(async () => {
  prisma = await connectAppPrisma()
  paris = await person('Jon Paris')
  smith = await person('Jon Smith')
  parisClaude = await claudeOf(paris, 'paris')
  smithClaude = await claudeOf(smith, 'smith')
  nightShift = await claudeOf(smith, 'night', 'Night shift')
  const list = (name: string, members: Row[]) => prisma.taskList.create({
    data: {
      name: `${prefix}-${name}`, color: '#3b82f6', ownerId: paris.id, defaultAssigneeId: parisClaude.id,
      listMembers: { create: members.map(({ id }) => ({ userId: id, role: 'member' })) },
    },
  })
  shared = (await list('shared', [smith, parisClaude, smithClaude, nightShift])).id
  parisOnly = (await list('alone', [parisClaude])).id
  parisTask = await newTask(shared, parisClaude, 'paris')
  smithTask = await newTask(shared, smithClaude, 'smith')
  aloneTask = await newTask(parisOnly, parisClaude, 'alone')
  caller.userId = paris.id
  caller.email = paris.email
})

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.user.deleteMany({ where: { id: { in: agentIds } } })
  await prisma.$disconnect()
})

describe('agents of two people who share a first name (ADEV-1414)', () => {
  it('on a task: its assignee and its comments', async () => {
    const { GET } = await import('@/app/api/v1/tasks/[id]/route')
    for (const [id, name] of [[parisTask, PARIS], [smithTask, SMITH], [aloneTask, ALONE]]) {
      const body = await read(await GET(request(`/api/v1/tasks/${id}`), at({ id })))
      expect(body.task.assignee.name).toBe(name)
      expect(body.task.comments[0].author.name).toBe(name)
    }
  })

  it('on the task list, each by the people on its own list', async () => {
    const { GET } = await import('@/app/api/v1/tasks/route')
    const { tasks } = await read(await GET(request('/api/v1/tasks?includeComments=true'), at({})))
    const named = (id: string) => tasks.find((row: any) => row.id === id)
    expect([parisTask, smithTask, aloneTask].map(id => named(id).assignee.name)).toEqual([PARIS, SMITH, ALONE])
    expect(named(smithTask).comments[0].author.name).toBe(SMITH)
  })

  it('in what a create and an edit answer, and the events they send', async () => {
    const { POST } = await import('@/app/api/v1/tasks/route')
    const { PUT } = await import('@/app/api/v1/tasks/[id]/route')
    sent.length = 0
    const body = { title: `${prefix}-new`, listIds: [shared], assigneeId: parisClaude.id }
    const created = await read(await POST(request('/api/v1/tasks', 'POST', body), at({})))
    expect(created.task.assignee.name).toBe(PARIS)
    const { id } = created.task
    const edited = await read(await PUT(request(`/api/v1/tasks/${id}`, 'PUT', { title: `${prefix}-newer` }), at({ id })))
    expect(edited.task.assignee.name).toBe(PARIS)
    await vi.waitFor(() => expect(sent.map(event => event.type)).toEqual(expect.arrayContaining(['task_created', 'task_updated'])))
    const shapes = sent.filter(event => event.data.v1Task).map(event => event.data.v1Task.assignee.name)
    expect(shapes.length).toBeGreaterThan(1)
    expect(new Set(shapes)).toEqual(new Set([PARIS]))
  })

  it('in the comments of a task, and in a new or edited one and its events', async () => {
    const { GET, POST } = await import('@/app/api/v1/tasks/[id]/comments/route')
    const path = `/api/v1/tasks/${smithTask}/comments`
    const { comments } = await read(await GET(request(path), at({ id: smithTask })))
    expect(comments[0].author.name).toBe(SMITH)

    sent.length = 0
    caller.userId = smithClaude.id
    caller.email = smithClaude.email
    try {
      const { comment } = await read(await POST(request(path, 'POST', { content: 'Done' }), at({ id: smithTask })))
      expect(comment.author.name).toBe(SMITH)
      const event = sent.find(({ type }) => type === 'comment_created')!
      expect(event.data.comment.author.name).toBe(SMITH)
      expect(event.data.comment.authorName).toBe(SMITH)

      const { GET: getOne, PUT } = await import('@/app/api/v1/comments/[id]/route')
      const id = comment.id as string
      const edited = await read(await PUT(request(`/api/v1/comments/${id}`, 'PUT', { content: 'Done now' }), at({ id })))
      expect(edited.comment.author.name).toBe(SMITH)
      expect(sent.find(({ type }) => type === 'comment_updated')!.data.comment.author.name).toBe(SMITH)
      const one = await read(await getOne(request(`/api/v1/comments/${id}`), at({ id })))
      expect(one.comment.author.name).toBe(SMITH)
    } finally {
      caller.userId = paris.id
      caller.email = paris.email
    }
  })

  it('in the members of a list', async () => {
    const { GET } = await import('@/app/api/v1/lists/[id]/members/route')
    const { members } = await read(await GET(request(`/api/v1/lists/${shared}/members`), at({ id: shared })))
    const name = (id: string) => members.find((member: any) => member.id === id).name
    expect([name(parisClaude.id), name(smithClaude.id)]).toEqual([PARIS, SMITH])
    expect(name(smith.id)).toBe('Jon Smith')
    // A name its owner chose is the name.
    expect(name(nightShift.id)).toBe('Night shift')
  })

  it('in the people of a project, by who is in it (ADEV-1684)', async () => {
    const { changeProjectMemberRole, readProjectMembers } = await import('@/services/project-member.service')
    const projectOf = (name: string, members: Row[]) => prisma.project.create({
      data: {
        name: `${prefix}-${name}`, color: '#3b82f6', ownerId: paris.id,
        members: { create: members.map(({ id }) => ({ userId: id, role: 'member' })) },
      },
      select: { id: true },
    })
    const [both, alone] = await Promise.all([
      projectOf('both', [smith, parisClaude, smithClaude, nightShift]),
      projectOf('one-jon', [parisClaude]),
    ])
    const { members } = await readProjectMembers(both.id, paris.id)
    const name = (id: string) => members.find(({ user }) => user.id === id)?.user.name
    expect([parisClaude, smithClaude, nightShift, smith].map(({ id }) => name(id))).toEqual([PARIS, SMITH, 'Night shift', 'Jon Smith'])
    const one = await readProjectMembers(alone.id, paris.id)
    expect(one.members.find(({ user }) => user.id === parisClaude.id)?.user.name).toBe(ALONE)

    const actor = { id: paris.id, name: 'Jon Paris', email: paris.email }
    const changed = await changeProjectMemberRole({ projectId: both.id, userId: smithClaude.id, role: 'member', actor })
    expect(changed.user.name).toBe(SMITH)
  })

  it('on one list, on all lists and in a list event: its members and its default assignee', async () => {
    const one = await import('@/app/api/v1/lists/[id]/route')
    const all = await import('@/app/api/v1/lists/route')
    const { loadV1ListsForViewers } = await import('@/lib/lists/v1-list-shape')
    const { list } = await read(await one.GET(request(`/api/v1/lists/${shared}`), at({ id: shared })))
    const { lists } = await read(await all.GET(request('/api/v1/lists'), at({})))
    const event = (await loadV1ListsForViewers(shared, [smith.id])).get(smith.id) as any
    for (const row of [list, lists.find((found: any) => found.id === shared), event]) {
      const name = (id: string) => row.listMembers.find((member: any) => member.userId === id).user.name
      expect([name(parisClaude.id), name(smithClaude.id), row.defaultAssignee.name]).toEqual([PARIS, SMITH, PARIS])
    }
    // The same agent, on a list with one Jon.
    expect(lists.find((row: any) => row.id === parisOnly).defaultAssignee.name).toBe(ALONE)
  })

  it('in search', async () => {
    const { installSearchQueryCore } = await import('@/lib/core-rules/search-query-core')
    installSearchQueryCore()
    const { GET } = await import('@/app/api/v1/search/route')
    const { tasks } = await read(await GET(request(`/api/v1/search?q=${encodeURIComponent(`${prefix}-smith`)}`), at({})))
    expect(tasks.find((row: any) => row.id === smithTask).assignee.name).toBe(SMITH)
  })
})
