/**
 * ADEV-1613, rule R9 of docs/specs/PROJECT_MEMBERSHIP.md: everywhere an agent's run can go once a
 * task is assigned. guest-webhooks-and-filters-adev-1600.test.ts covers what the notifiers build.
 * This follows the real service to the network: the run owner's server, the server set for the whole
 * deployment, our own receiver, and the model Astrid asks herself.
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

/** `nameless` and `member` are in the project. `guest` and `listOwner` are only on its list. */
const PEOPLE = ['projectOwner', 'member', 'nameless', 'listOwner', 'guest'] as const
type Person = (typeof PEOPLE)[number]

const prefix = runPrefix('webhook-addresses').toLowerCase()
const addressOf = (person: Person) => `${prefix}-${person.toLowerCase()}@example.test`
const addressesIn = (body: string) => PEOPLE.filter(person => body.includes(addressOf(person)))

let prisma: PrismaClient
const id = {} as Record<Person, string>
let agentId = ''
let projectId = ''
const sent: Array<{ url: string; body: string }> = []
let refuse: (url: string) => boolean = () => false

/** A task by `member` whose agent run belongs to `runner`. */
async function taskRunBy(runner: Person): Promise<string> {
  const list = await prisma.taskList.create({
    data: buildListCreate(id.listOwner, {
      name: `${prefix} L1`,
      project: { connect: { id: projectId } },
      aiAgentConfiguredBy: id[runner],
      listMembers: { create: [{ userId: id.guest, role: 'member' }, { userId: agentId, role: 'member' }] },
    }),
  })
  const task = await prisma.task.create({
    data: {
      title: `${prefix} task`, creatorId: id.member, assigneeId: agentId,
      lists: { connect: { id: list.id } },
      comments: {
        create: [
          { authorId: null, content: `${addressOf('nameless')} created this task` },
          { authorId: id.nameless, content: 'from nameless' },
          { authorId: id.listOwner, content: 'from listOwner' },
        ],
      },
    },
  })
  return task.id
}

async function assign(runner: Person): Promise<void> {
  const { aiAgentWebhookService } = await import('@/lib/ai-agent-webhook-service')
  await aiAgentWebhookService.notifyTaskAssignment(await taskRunBy(runner), agentId)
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
        events: ['task.assigned'], agents: ['claude'],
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

describe("ADEV-1613: an agent's run does not carry the project's addresses to a guest", () => {
  it("the run owner's server: none for a guest, unchanged for one of the project's people", async () => {
    await assign('guest')
    expect(addressesIn(bodyFor('https://guest.example.test/hook'))).toEqual([])
    await assign('member')
    expect(addressesIn(bodyFor('https://member.example.test/hook'))).toEqual(['member', 'nameless'])
  })

  it("the server set for the whole deployment, after the guest's own refused", async () => {
    vi.stubEnv('CLAUDE_REMOTE_WEBHOOK_URL', 'https://deployment.example.test/hook')
    vi.stubEnv('CLAUDE_REMOTE_WEBHOOK_SECRET', 'test-secret')
    try {
      refuse = target => target.startsWith('https://guest.')
      await assign('guest')
      expect(addressesIn(bodyFor('https://deployment.example.test/hook'))).toEqual([])
    } finally {
      vi.stubEnv('CLAUDE_REMOTE_WEBHOOK_URL', '')
      await prisma.userWebhookConfig.update({ where: { userId: id.guest }, data: { failureCount: 0 } })
    }
  })

  it('leaves a payload our own receiver still accepts', async () => {
    await assign('guest')
    const { POST } = await import('@/app/api/ai-agent/webhook/route')
    const { NextRequest } = await import('next/server')
    const response = await POST(new NextRequest('http://localhost/api', {
      method: 'POST', body: bodyFor('https://guest.example.test/hook'),
    }))
    expect(response.status, await response.clone().text()).toBe(200)
  })

  it.each([['guest', []], ['member', ['nameless']]] as const)(
    "the prompt Astrid's own run sends to the model, for the %s",
    async (person, expected) => {
      const { runAssistantWorkflow } = await import('@/lib/assistant-workflow/run-assistant-workflow')
      const { agentEmail } = await import('@/lib/brand/agent-emails')
      const result = await runAssistantWorkflow({
        taskId: await taskRunBy(person), agentEmail: agentEmail('claude'), creatorId: id[person],
      })
      expect(result.ok, JSON.stringify(result)).toBe(true)
      const prompt = sent.find(request => request.url.startsWith('https://api.anthropic.com/'))!.body
      expect(prompt).toContain('from listOwner')
      expect(addressesIn(prompt)).toEqual(expected)
    },
  )
})
