import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { installTestSearchCore } from '@/tests/support/install-search-core'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1600, rule R9 of docs/specs/PROJECT_MEMBERSHIP.md: a guest on one list is not told the
 * addresses of the project's people. ADEV-1598 did it for responses and live events. These are the
 * webhooks that run an agent, and the filters that would confirm a guessed address.
 */
const caller = vi.hoisted(() => {
  // The agent's token is stored encrypted when a run is dispatched.
  process.env.ENCRYPTION_KEY ??= '0'.repeat(64)
  return { id: '' }
})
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
// The receivers below are not real hosts; what would be sent to them is what is under test.
vi.mock('@/lib/security/outbound-url', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/security/outbound-url')>()),
  assertPublicOutboundUrl: vi.fn(async () => undefined),
}))

/** `nameless` is in the project and has no name; `former` has left it; `seated` is in it and on L1 too. */
const PEOPLE = ['projectOwner', 'projectMember', 'nameless', 'former', 'seated', 'listOwner', 'guest'] as const
type Person = (typeof PEOPLE)[number]
const NOT_ON_L1: readonly Person[] = ['projectOwner', 'projectMember', 'nameless', 'former']

const prefix = runPrefix('guest_hooks').toLowerCase()
const addressOf = (person: Person) => `${prefix}-${person.toLowerCase()}@example.test`
const addressesIn = (value: unknown) => {
  const text = JSON.stringify(value)
  return PEOPLE.filter(person => text.includes(addressOf(person)))
}

let prisma: PrismaClient
const id = {} as Record<Person, string>
let agentId = ''
/** L1 and L2 are in the project; the guest is only on L1. L9 is in no project. */
let L1 = ''
let L2 = ''
let L9 = ''

type Handler = (req: NextRequest, ctx: { params: Promise<unknown> }) => Promise<Response>
interface FoundTask { id: string; assignee: { id: string; email?: string } | null }

async function get(person: Person, handler: unknown, query: string) {
  caller.id = id[person]
  const response = await (handler as Handler)(new NextRequest(`http://localhost/x?${query}`), { params: Promise.resolve({}) })
  expect(response.status).toBe(200)
  return await response.json() as { tasks: FoundTask[]; total?: number; meta: { total?: number } }
}
const tasksRoute = async () => (await import('@/app/api/v1/tasks/route')).GET
const searchRoute = async () => (await import('@/app/api/v1/search/route')).GET
const ids = (tasks: FoundTask[]) => tasks.map(task => task.id).sort()

const newTask = (creator: Person, assigneeId: string, listIds: string[]) => prisma.task.create({
  data: {
    title: `${prefix} task`, description: '', creatorId: id[creator], assigneeId,
    lists: { connect: listIds.map(listId => ({ id: listId })) },
    comments: {
      create: [
        { content: `${addressOf('nameless')} created this task` },
        ...(['nameless', 'projectMember', 'listOwner'] as const).map(person => ({ authorId: id[person], content: 'hello' })),
      ],
    },
  },
  include: { comments: true },
})

beforeAll(async () => {
  prisma = await connectAppPrisma()
  installTestSearchCore()
  for (const person of PEOPLE) {
    id[person] = (await prisma.user.create({
      data: buildUserCreate({ email: addressOf(person), name: person === 'nameless' ? null : `The ${person}` }),
    })).id
  }
  agentId = (await prisma.user.create({
    data: buildUserCreate({
      email: `${prefix}-agent@example.test`, name: 'Outside Agent', isAIAgent: true, aiAgentType: 'claude_agent',
      webhookUrl: 'https://agent.example.test/hook',
    }),
  })).id
  const project = await prisma.project.create({
    data: {
      name: `${prefix}-project`, color: '#3b82f6', ownerId: id.projectOwner,
      members: { create: (['projectMember', 'nameless', 'seated'] as const).map(person => ({ userId: id[person], role: 'member' })) },
    },
  })
  const newList = async (name: string, inProject: boolean, seats: string[]) => (await prisma.taskList.create({
    data: buildListCreate(id.listOwner, {
      name: `${prefix} ${name}`,
      githubRepositoryId: 'example/repo',
      ...(inProject ? { project: { connect: { id: project.id } } } : {}),
      listMembers: { create: seats.map(userId => ({ userId, role: 'member' })) },
    }),
  })).id
  L1 = await newList('L1', true, [id.guest, id.seated, agentId])
  L2 = await newList('L2', true, [])
  L9 = await newList('L9', false, [id.guest, agentId])
}, 60_000)

afterAll(async () => {
  vi.unstubAllGlobals()
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('ADEV-1600: a webhook says no more than its receiver may read', () => {
  const toUser = vi.fn()
  const toAgent = vi.fn()
  beforeEach(() => {
    toUser.mockReset()
    toAgent.mockReset()
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
      toAgent(JSON.parse(init.body))
      return new Response('{}')
    }))
  })

  /** What `runner`'s own webhook, and then the agent's, are sent about a task made by `nameless`. */
  async function dispatch(kind: 'assignment' | 'comment', runner: Person, listIds: string[]) {
    await prisma.taskList.updateMany({ where: { id: { in: listIds } }, data: { aiAgentConfiguredBy: id[runner] } })
    const task = await newTask('nameless', agentId, listIds)
    const sendToUserWebhook = async (userId: string, _event: string, payload: unknown) => {
      toUser(userId, payload)
      return { sent: false }
    }
    if (kind === 'assignment') {
      const { notifyTaskAssignment } = await import('@/lib/webhooks/task-assignment-notifier')
      await notifyTaskAssignment({ taskId: task.id, aiAgentId: agentId }, { prisma, pushService: {} as never, sendToUserWebhook })
    } else {
      const { notifyCommentOnAssignedTask } = await import('@/lib/webhooks/comment-notifier')
      const comment = task.comments.find(one => one.authorId === id.nameless)!
      await notifyCommentOnAssignedTask(
        { taskId: task.id, commentId: comment.id, commentContent: comment.content, commenterName: '' },
        { prisma, sendToUserWebhook, sendWebhookNotification: async (_url, payload) => { toAgent(payload) } },
      )
    }
    expect(toUser).toHaveBeenCalledTimes(1)
    expect(toUser.mock.calls[0][0]).toBe(id[runner])
    expect(toAgent).toHaveBeenCalledTimes(1)
    return { user: toUser.mock.calls[0][1], agent: toAgent.mock.calls[0][0] }
  }

  describe.each(['assignment', 'comment'] as const)('%s', kind => {
    it("carries no address of the project's people to a guest, nor to an agent on the list", async () => {
      const sent = await dispatch(kind, 'guest', [L1])
      for (const payload of [sent.user, sent.agent]) {
        expect(addressesIn(payload).filter(person => NOT_ON_L1.includes(person))).toEqual([])
        expect(payload.creator.id).toBe(id.nameless)
        expect(payload.creator).not.toHaveProperty('email')
        const authors = payload.comments.map((comment: { authorName: string }) => comment.authorName)
        expect(authors).toEqual(expect.arrayContaining(['Unknown', 'The projectMember', 'The listOwner']))
      }
    })

    it("carries them to the project's own people, as before", async () => {
      const { user } = await dispatch(kind, 'seated', [L1])
      expect(user.creator.email).toBe(addressOf('nameless'))
      expect(user.comments.map((comment: { authorName: string }) => comment.authorName)).toContain(addressOf('nameless'))
    })

    it('changes nothing on a list outside every project', async () => {
      const { user, agent } = await dispatch(kind, 'guest', [L9])
      expect(user.creator.email).toBe(addressOf('nameless'))
      expect(agent.creator.email).toBe(addressOf('nameless'))
    })

    it('counts every list the task is on, not only the first', async () => {
      const { user } = await dispatch(kind, 'guest', [L1, L9])
      expect(addressesIn(user).filter(person => NOT_ON_L1.includes(person))).toEqual([])
    })
  })

  it('starting a coding workflow follows the same rule, in its webhook and its answer', async () => {
    const { aiAgentWebhookService } = await import('@/lib/ai-agent-webhook-service')
    const { POST } = await import('@/app/api/coding-workflow/create/route')
    const send = vi.spyOn(aiAgentWebhookService, 'sendToUserWebhook').mockResolvedValue({ sent: true })
    try {
      for (const person of ['guest', 'seated'] as const) {
        await prisma.taskList.update({ where: { id: L1 }, data: { aiAgentConfiguredBy: id[person] } })
        const task = await newTask('nameless', agentId, [L1])
        caller.id = id[person]
        const response = await POST(new NextRequest('http://localhost/x', {
          method: 'POST', body: JSON.stringify({ taskId: task.id, assigneeId: agentId }),
        }))
        expect(response.status).toBe(200)
        const expected = person === 'guest' ? [] : ['nameless']
        expect(addressesIn(await response.json()), `answer to ${person}`).toEqual(expected)
        expect(send.mock.lastCall![0]).toBe(id[person])
        expect(addressesIn(send.mock.lastCall![2]), `webhook to ${person}`).toEqual(expected)
      }
    } finally {
      send.mockRestore()
    }
  })
})

describe('ADEV-1600: a filter does not confirm a guessed address', () => {
  beforeAll(async () => {
    await prisma.task.deleteMany({ where: { title: { startsWith: prefix } } })
    for (const assignee of PEOPLE) {
      for (const listIds of [[L1], [L2], [L9], [L1, L9], [L1, L2], []]) {
        // On no list, only its creator and assignee can see it.
        await newTask(listIds.length > 0 ? 'listOwner' : 'guest', id[assignee], listIds)
      }
    }
  }, 60_000)

  it.each(['former', 'projectMember', 'nameless', 'projectOwner'] as const)('finds a guest nothing on L1 for %s', async person => {
    const address = encodeURIComponent(addressOf(person))
    const byParameter = await get('guest', await tasksRoute(), `listId=${L1}&assigneeEmail=${address}`)
    expect(byParameter.tasks).toEqual([])
    expect(byParameter.meta.total).toBe(0)
    // Search has no list id: only the task on L9 and the one on no list may answer.
    const bySearch = await get('guest', await searchRoute(), `q=assignee:${address}`)
    expect(bySearch.tasks).toHaveLength(2)
    expect(bySearch.total).toBe(2)
  })

  /** The filter and the response are one rule: it finds exactly the tasks that show the address. */
  it.each(PEOPLE)('finds %s exactly the tasks whose assignee address they are shown', async reader => {
    const everything = (await get(reader, await tasksRoute(), 'limit=1000')).tasks
    for (const assignee of PEOPLE) {
      const shown = ids(everything.filter(task => task.assignee?.email === addressOf(assignee)))
      const address = encodeURIComponent(addressOf(assignee).toUpperCase())
      expect(ids((await get(reader, await tasksRoute(), `limit=1000&assigneeEmail=${address}`)).tasks), assignee).toEqual(shown)
      expect(ids((await get(reader, await searchRoute(), `limit=100&q=assignee:${address}`)).tasks), assignee).toEqual(shown)
    }
    // Otherwise the comparison above says nothing.
    expect(everything.length).toBeGreaterThan(0)
  })

  it("still finds the project's own people their colleagues", async () => {
    const address = encodeURIComponent(addressOf('projectMember'))
    expect((await get('seated', await tasksRoute(), `listId=${L1}&assigneeEmail=${address}`)).tasks).toHaveLength(3)
    expect((await get('seated', await searchRoute(), `q=assignee:${address}`)).tasks).toHaveLength(4)
  })

  it('takes the address as written, never as a pattern', async () => {
    for (const pattern of ['%', `${prefix}%`, addressOf('guest').replace('guest', '_____')]) {
      expect((await get('guest', await tasksRoute(), `assigneeEmail=${encodeURIComponent(pattern)}`)).tasks, pattern).toEqual([])
    }
  })

  it("does not match a guest's text on an address in Astrid's own comments", async () => {
    const q = `q=${encodeURIComponent(addressOf('nameless'))}`
    const onL1 = new Set((await get('guest', await tasksRoute(), `listId=${L1}&limit=1000`)).tasks.map(task => task.id))
    expect((await get('guest', await searchRoute(), `limit=100&${q}`)).tasks.filter(task => onL1.has(task.id))).toEqual([])
    expect((await get('seated', await searchRoute(), `limit=100&${q}`)).tasks.length).toBeGreaterThan(0)
  })
})
