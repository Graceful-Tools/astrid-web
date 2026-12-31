/**
 * ADEV-1613, rule R9 of docs/specs/PROJECT_MEMBERSHIP.md: an agent webhook goes to somebody's
 * server, so it says no more than that person may read. Real rows and the real senders; only the
 * network and the choice of webhook over polling are replaced.
 */
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setRealtimeBus } from '@/lib/realtime/bus'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

vi.mock('@/lib/ai/agent-execution-mode', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/ai/agent-execution-mode')>()),
  isPollingOnlyAgent: vi.fn(async () => false),
}))
vi.mock('@/lib/security/outbound-url', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/security/outbound-url')>()),
  assertPublicOutboundUrl: vi.fn(async () => undefined),
}))
vi.mock('@/lib/api-key-cache', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-key-cache')>()),
  getAIServiceCredential: vi.fn(async () => 'test-key'),
}))
const caller = vi.hoisted(() => ({ id: '' }))
vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => ({ user: { id: caller.id, email: 'caller@example.test', name: 'Caller' } })),
}))

/** `nameless` and `member` are in the project. `guest` and `listOwner` are only on its list L1. */
const PEOPLE = ['projectOwner', 'member', 'nameless', 'listOwner', 'guest'] as const
type Person = (typeof PEOPLE)[number]
const PROJECT_ONLY: readonly Person[] = ['projectOwner', 'member', 'nameless']

const prefix = runPrefix('webhook-addresses').toLowerCase()
const addressOf = (person: Person) => `${prefix}-${person.toLowerCase()}@example.test`
const addressesIn = (body: string) => PEOPLE.filter(person => body.includes(addressOf(person)))

let prisma: PrismaClient
const id = {} as Record<Person, string>
let agentId = ''
let projectId = ''
const sent: Array<{ url: string; body: string }> = []
let refuse: (url: string) => boolean = () => false

/** A task by `member` whose agent run belongs to `runner`, or whose agent has its own endpoint. */
async function taskRunBy(runner: Person, options: { agent?: string; alsoOutside?: boolean } = {}) {
  const agent = options.agent ?? agentId
  const list = await prisma.taskList.create({
    data: buildListCreate(id.listOwner, {
      name: `${prefix} L1`,
      project: { connect: { id: projectId } },
      aiAgentConfiguredBy: id[runner],
      githubRepositoryId: 'example/repo',
      listMembers: { create: [{ userId: id.guest, role: 'member' }, { userId: agent, role: 'member' }] },
    }),
  })
  const outside = options.alsoOutside
    ? await prisma.taskList.create({
        data: buildListCreate(id.listOwner, {
          name: `${prefix} L9`, aiAgentConfiguredBy: id[runner],
          listMembers: { create: [{ userId: id.guest, role: 'member' }] },
        }),
      })
    : null
  const task = await prisma.task.create({
    data: {
      title: `${prefix} task`, creatorId: id.member, assigneeId: agent,
      lists: { connect: [{ id: list.id }, ...(outside ? [{ id: outside.id }] : [])] },
      comments: {
        create: [
          { authorId: null, content: `${addressOf('nameless')} created this task` },
          { authorId: id.nameless, content: 'from nameless' },
          { authorId: id.listOwner, content: 'from listOwner' },
        ],
      },
    },
    include: { comments: true },
  })
  return { taskId: task.id, commentId: task.comments.find(comment => comment.authorId === id.nameless)!.id }
}

const service = async () => (await import('@/lib/ai-agent-webhook-service')).aiAgentWebhookService
type Made = { taskId: string; commentId: string }
const notify: Record<string, (made: Made, agent?: string) => Promise<unknown>> = {
  'an assignment': async ({ taskId }, agent = agentId) => (await service()).notifyTaskAssignment(taskId, agent),
  'a comment': async ({ taskId, commentId }) => (await service()).notifyCommentOnAssignedTask(taskId, commentId, 'from nameless', 'Someone'),
}
const bodyFor = (url: string) => {
  const found = sent.filter(request => request.url === url)
  expect(found, `sent to ${url}`).toHaveLength(1)
  return found[0].body
}

beforeAll(async () => {
  // The agent's MCP token is stored encrypted. A key for this run only.
  vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32))
  prisma = await connectAppPrisma()
  setRealtimeBus({
    kind: 'upstash', publish: async () => {}, subscribe: () => () => {}, replaySince: async () => [], close: async () => {},
  })
  for (const person of PEOPLE) {
    id[person] = (await prisma.user.create({
      data: buildUserCreate({ email: addressOf(person), name: person === 'nameless' ? null : `The ${person}` }),
    })).id
    await prisma.userWebhookConfig.create({
      data: {
        userId: id[person], webhookUrl: `https://${person.toLowerCase()}.example.test/hook`, webhookSecret: 'test-secret',
        events: ['task.assigned', 'comment.created'], agents: ['claude'],
      },
    })
  }
  agentId = (await prisma.user.create({
    data: buildUserCreate({
      email: `${prefix}-claude@example.test`, name: 'Claude Agent', isAIAgent: true, aiAgentType: 'claude_agent',
      webhookUrl: 'https://agent.example.test/hook',
    }),
  })).id
  projectId = (await prisma.project.create({
    data: {
      name: `${prefix}-project`, color: '#3b82f6', ownerId: id.projectOwner,
      members: { create: (['member', 'nameless'] as const).map(person => ({ userId: id[person], role: 'member' })) },
    },
  })).id
}, 60_000)

beforeEach(() => {
  sent.length = 0
  refuse = () => false
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
    sent.push({ url: String(url), body: String(init?.body) })
    return new Response('{}', { status: refuse(String(url)) ? 500 : 200 })
  }))
})

afterAll(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  setRealtimeBus(undefined)
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe("ADEV-1613: an agent webhook does not carry the project's addresses to a guest's server", () => {
  it.each(Object.keys(notify))('%s, to the server of whoever owns the run', async name => {
    await notify[name](await taskRunBy('guest'))
    const text = bodyFor('https://guest.example.test/hook')
    expect(addressesIn(text)).toEqual([])
    const payload = JSON.parse(text)
    expect(payload.creator).toEqual({ id: id.member, name: 'The member' })
    expect(payload.comments.map((comment: { authorName: string }) => comment.authorName).sort())
      .toEqual(['Someone', 'The listOwner', 'Unknown'])
    expect(text).toContain('Someone created this task')
  })

  it.each(Object.keys(notify))("%s is unchanged for one of the project's people", async name => {
    await notify[name](await taskRunBy('member'))
    const text = bodyFor('https://member.example.test/hook')
    const payload = JSON.parse(text)
    expect(payload.creator).toEqual({ id: id.member, name: 'The member', email: addressOf('member') })
    expect(payload.comments.map((comment: { authorName: string }) => comment.authorName).sort())
      .toEqual([addressOf('nameless'), 'The listOwner', 'Unknown'].sort())
    expect(text).toContain(`${addressOf('nameless')} created this task`)
  })

  it('judges a task by all of its lists, not only the first', async () => {
    await notify['an assignment'](await taskRunBy('guest', { alsoOutside: true }))
    expect(addressesIn(bodyFor('https://guest.example.test/hook')).filter(person => PROJECT_ONLY.includes(person))).toEqual([])
  })

  it.each(Object.keys(notify))("%s, to an agent's own endpoint", async name => {
    const url = `https://agent-${name.replace(' ', '-')}.example.test/hook`
    const agent = (await prisma.user.create({
      data: buildUserCreate({ email: `${prefix}-${name.replace(' ', '-')}@bots.example.test`, name: 'Helper', isAIAgent: true, webhookUrl: url }),
    })).id
    // The project's own person owns the run, but the agent is only on the list.
    refuse = target => target.startsWith('https://member.')
    await prisma.userWebhookConfig.update({ where: { userId: id.member }, data: { failureCount: 0 } })
    await notify[name](await taskRunBy('member', { agent }), agent)
    expect(addressesIn(bodyFor(url)).filter(person => PROJECT_ONLY.includes(person))).toEqual([])
  })

  it('the server set for the whole deployment, after the guest\'s own refused', async () => {
    vi.stubEnv('CLAUDE_REMOTE_WEBHOOK_URL', 'https://deployment.example.test/hook')
    vi.stubEnv('CLAUDE_REMOTE_WEBHOOK_SECRET', 'test-secret')
    try {
      refuse = target => target.startsWith('https://guest.')
      await notify['an assignment'](await taskRunBy('guest'))
      expect(addressesIn(bodyFor('https://deployment.example.test/hook'))).toEqual([])
    } finally {
      vi.stubEnv('CLAUDE_REMOTE_WEBHOOK_URL', '')
      await prisma.userWebhookConfig.update({ where: { userId: id.guest }, data: { failureCount: 0 } })
    }
  })

  it('leaves a payload our own receiver still accepts', async () => {
    await notify['an assignment'](await taskRunBy('guest'))
    const { POST } = await import('@/app/api/ai-agent/webhook/route')
    const { NextRequest } = await import('next/server')
    const response = await POST(new NextRequest('http://localhost/api', {
      method: 'POST', body: bodyFor('https://guest.example.test/hook'),
    }))
    expect(response.status, await response.clone().text()).toBe(200)
  })

  it("the prompt Astrid's own run sends to the model instead", async () => {
    const { runAssistantWorkflow } = await import('@/lib/assistant-workflow/run-assistant-workflow')
    const { agentEmail } = await import('@/lib/brand/agent-emails')
    for (const person of ['guest', 'member'] as const) {
      sent.length = 0
      const { taskId } = await taskRunBy(person)
      const result = await runAssistantWorkflow({ taskId, agentEmail: agentEmail('claude'), creatorId: id[person] })
      expect(result.ok, JSON.stringify(result)).toBe(true)
      const prompt = sent.find(request => request.url.startsWith('https://api.anthropic.com/'))!.body
      expect(prompt).toContain('from listOwner')
      expect(addressesIn(prompt)).toEqual(person === 'member' ? ['nameless'] : [])
    }
  })

  it('starting a coding workflow', async () => {
    const { POST } = await import('@/app/api/coding-workflow/create/route')
    const { NextRequest } = await import('next/server')
    for (const person of ['guest', 'member'] as const) {
      caller.id = id.guest
      const { taskId } = await taskRunBy(person)
      const response = await POST(new NextRequest('http://localhost/api', {
        method: 'POST', body: JSON.stringify({ taskId, assigneeId: agentId }),
      }))
      expect(response.status, await response.clone().text()).toBe(200)
      expect(addressesIn(bodyFor(`https://${person}.example.test/hook`))).toEqual(person === 'member' ? ['member'] : [])
    }
  })
})
