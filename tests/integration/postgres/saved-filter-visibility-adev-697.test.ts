import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { installTestListPermissionsCore } from '@/tests/helpers/list-permissions-core'
import { installSearchQueryCore } from '@/lib/core-rules/search-query-core'
import { cleanupPrefix, connectAppPrisma, listIdsForTask, runPrefix } from './support/db'

installTestListPermissionsCore()
// Search refuses (503) without core's parser, which instrumentation.ts installs on the server.
installSearchQueryCore('')

/**
 * ADEV-697 (rule 5 of ADEV-694), against real rows. Jon, in his words: "If I share a saved filter
 * like 'high priority, due today' that should not give other users the right to see my tasks!
 * But their tasks that are high priority, due today."
 *
 * Jon owns a private list with his own priority-3 tasks, one of them private, and a saved filter
 * "priority 3, due today" whose "in lists" names that private list. Ana is a member of the saved
 * filter and owns a list with her own priority-3 task. Postgres, not a mock, decides what each
 * surface returns to Ana: the tasks route (which MCP `get_tasks` calls), search, the saved filter
 * itself, and who hears a live update of Jon's task. Only authentication and the SSE transport
 * are replaced.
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

const broadcasts: Array<{ userIds: string[]; event: unknown }> = []
vi.mock('@/lib/sse-utils', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/sse-utils')>()
  return {
    ...actual,
    broadcastToUsers: vi.fn(async (userIds: string[], event: unknown) => {
      broadcasts.push({ userIds: [...userIds], event })
    }),
  }
})

let prisma: PrismaClient
const prefix = runPrefix('savedfilter')
const MARK = `${prefix}-hot`

type Handler = (req: NextRequest, ctx?: unknown) => Promise<Response>
let tasksGET: Handler
let searchGET: Handler
let listGET: Handler

let jon: { id: string }
let ana: { id: string }
let jonList: { id: string; name: string }
let anaList: { id: string }
let savedFilter: { id: string }
let jonTask: { id: string }
let jonPrivateTask: { id: string }
let anaTask: { id: string }

beforeAll(async () => {
  prisma = await connectAppPrisma()
  ;({ GET: tasksGET } = (await import('@/app/api/v1/tasks/route')) as unknown as { GET: Handler })
  ;({ GET: searchGET } = (await import('@/app/api/v1/search/route')) as unknown as { GET: Handler })
  ;({ GET: listGET } = (await import('@/app/api/v1/lists/[id]/route')) as unknown as { GET: Handler })

  jon = await prisma.user.create({ data: buildUserCreate({ email: `${prefix}-jon@example.test` }) })
  ana = await prisma.user.create({ data: buildUserCreate({ email: `${prefix}-ana@example.test` }) })

  jonList = await prisma.taskList.create({
    data: buildListCreate(jon.id, { name: `${prefix} Jon secret plans` }),
  })
  anaList = await prisma.taskList.create({ data: buildListCreate(ana.id) })
  savedFilter = await prisma.taskList.create({
    data: {
      ...buildListCreate(jon.id, { name: `${prefix} High priority, due today` }),
      isVirtual: true,
      filterPriority: '3',
      filterDueDate: 'today',
      filterInLists: `list:${jonList.id}`,
      listMembers: { create: { userId: ana.id, role: 'member' } },
    },
  })

  const today = new Date()
  jonTask = await prisma.task.create({
    data: buildTaskCreate(jon.id, jonList.id, { title: `${MARK} Jon`, priority: 3, dueDateTime: today }),
  })
  jonPrivateTask = await prisma.task.create({
    data: buildTaskCreate(jon.id, jonList.id, {
      title: `${MARK} Jon private`,
      priority: 3,
      dueDateTime: today,
      isPrivate: true,
    }),
  })
  anaTask = await prisma.task.create({
    data: buildTaskCreate(ana.id, anaList.id, { title: `${MARK} Ana`, priority: 3, dueDateTime: today }),
  })
})

afterAll(async () => {
  if (prisma) {
    await cleanupPrefix(prisma, prefix)
    await prisma.$disconnect()
  }
})

beforeEach(() => {
  currentUserId = ana.id
  broadcasts.length = 0
})

const jonsTaskIds = () => [jonTask.id, jonPrivateTask.id]

async function json(res: Response) {
  if (res.status !== 200) throw new Error(`HTTP ${res.status}: ${await res.text()}`)
  return res.json() as Promise<Record<string, unknown>>
}

describe('a shared saved filter shares its definition, never the owner\'s tasks (ADEV-697)', () => {
  it('the tasks route for the saved filter (what MCP get_tasks calls) gives Ana none of Jon\'s tasks', async () => {
    const body = await json(await tasksGET(new NextRequest(`http://localhost/api/v1/tasks?listId=${savedFilter.id}`)))
    const ids = (body.tasks as Array<{ id: string }>).map(t => t.id)
    for (const id of jonsTaskIds()) expect(ids).not.toContain(id)
  })

  it('Ana\'s full task sync holds her own matching task and none of Jon\'s', async () => {
    const body = await json(await tasksGET(new NextRequest('http://localhost/api/v1/tasks?limit=500')))
    const ids = (body.tasks as Array<{ id: string }>).map(t => t.id)
    expect(ids).toContain(anaTask.id)
    for (const id of jonsTaskIds()) expect(ids).not.toContain(id)
  })

  it('search finds Ana\'s own task and none of Jon\'s', async () => {
    const body = await json(
      await searchGET(new NextRequest(`http://localhost/api/v1/search?q=${encodeURIComponent(MARK)}&limit=50`)),
    )
    const ids = (body.tasks as Array<{ id: string }>).map(t => t.id)
    expect(ids).toContain(anaTask.id)
    for (const id of jonsTaskIds()) expect(ids).not.toContain(id)
  })

  it('Jon himself still finds both his tasks, so the searches above can see them', async () => {
    currentUserId = jon.id
    const body = await json(
      await searchGET(new NextRequest(`http://localhost/api/v1/search?q=${encodeURIComponent(MARK)}&limit=50`)),
    )
    const ids = (body.tasks as Array<{ id: string }>).map(t => t.id)
    for (const id of jonsTaskIds()) expect(ids).toContain(id)
    expect(ids).not.toContain(anaTask.id)
  })

  it('reading the saved filter never names the private list its "in lists" points at', async () => {
    const res = await listGET(new NextRequest(`http://localhost/api/v1/lists/${savedFilter.id}`), {
      params: Promise.resolve({ id: savedFilter.id }),
    })
    const text = JSON.stringify(await json(res))
    expect(text).not.toContain(jonList.name)
    expect(text).not.toContain(jonTask.id)
    expect(text).not.toContain(jonPrivateTask.id)
  })

  it('a live update of Jon\'s task is not sent to Ana', async () => {
    const { updateTaskWithSideEffects } = await import('@/services/task.service')
    await updateTaskWithSideEffects({
      taskId: jonTask.id,
      actorId: jon.id,
      actorName: 'Jon',
      intent: { title: `${MARK} Jon renamed` },
    })
    const recipients = new Set(broadcasts.flatMap(b => b.userIds))
    expect(recipients.has(ana.id)).toBe(false)
  })

  it('no update connects a task to the saved filter, so membership of it reaches no task', async () => {
    const { updateTaskWithSideEffects } = await import('@/services/task.service')
    await updateTaskWithSideEffects({
      taskId: jonTask.id,
      actorId: jon.id,
      actorName: 'Jon',
      intent: { listIds: [jonList.id, savedFilter.id] },
    })
    expect(await listIdsForTask(prisma, jonTask.id)).toEqual([jonList.id])
    const onFilter = await prisma.task.count({ where: { lists: { some: { id: savedFilter.id } } } })
    expect(onFilter).toBe(0)
  })
})
