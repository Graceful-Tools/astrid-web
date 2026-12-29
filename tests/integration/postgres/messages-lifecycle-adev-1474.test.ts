import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { describeServerLifecycle, type Door, type ServerUnderTest } from '@/tests/support/messages-lifecycle/server-cases'
import { connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1474: the real claim code keeps the promises the runner tests' in-memory server makes,
 * for a person's own computer and for the approved service.
 */
vi.mock('@/lib/sse-utils', () => ({ broadcastToUsers: vi.fn(async () => {}) }))
vi.mock('@/lib/feature-flags', () => ({ isFeatureEnabled: async () => true }))
// The service exists only on a partner's own deployment.
vi.mock('@/lib/brand/config', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/brand/config')>()),
  IS_ASTRID_IDENTITY: false,
}))

const prefix = runPrefix('messageslifecycle')
let prisma: PrismaClient
let bindingId: string
let server: ServerUnderTest
const channels: string[] = []

/** A setting is on for a whole deployment, so it is set again before each call. */
function answeredBy(door: Door) {
  if (door === 'service') process.env.ASTRID_MESSAGES_SERVICE_BINDING = bindingId
  else delete process.env.ASTRID_MESSAGES_SERVICE_BINDING
}

beforeAll(async () => {
  process.env.ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS = 'true'
  prisma = await connectAppPrisma()
  const computer = await import('@/lib/chat-computer')
  const { performRequestAction } = await import('@/lib/chat-computer-actions')
  const { replyRequestId } = await import('@/lib/chat-reply-key')
  const enrollment = await import('@/lib/runtime-binding/enrollment')

  const person = (name: string) =>
    prisma.user.create({
      data: {
        ...buildUserCreate({ email: `${prefix}-${name}-${Math.random().toString(36).slice(2)}@example.test`, name }),
        mcpSettings: JSON.stringify({ agentModes: { astrid: 'polling' } }),
      },
    })

  const admin = { userId: (await person('admin')).id }
  await prisma.adminUser.create({ data: admin })
  const binding = await enrollment.createRuntimeBinding(admin, {
    managementScope: 'deployment-business',
    runtimeKind: 'business-machine',
    runtimeSubjectId: `${prefix}-client`,
    allowedAgentIds: ['astrid'],
    allowedBoardIds: [],
    allowedRepositoryRefs: [],
    transport: 'polling',
    maxConcurrentRuns: 1,
    billingSource: 'business-provided',
    credentialRef: 'cred:messages',
    billingAccountRef: 'payer:acme',
    answersMessages: true,
  })
  bindingId = binding.id
  for (const action of ['verify', 'approve', 'activate'] as const) {
    await enrollment.transitionRuntimeBinding(admin, bindingId, action)
  }

  const asker = new Map<string, string>()
  server = {
    async waiting(door) {
      answeredBy(door)
      const user = await person('asker')
      const channel = await prisma.chatChannel.create({ data: { virtualKey: `virtual-chat:${user.id}:my-tasks` } })
      channels.push(channel.id)
      const message = await prisma.chatMessage.create({
        data: { channelId: channel.id, authorId: user.id, content: 'What is due today?' },
      })
      expect(await computer.recordForOwnComputer({ messageId: message.id, userId: user.id, sentInApp: true })).toMatchObject({ recorded: true, by: door })
      asker.set(message.id, user.id)
      return message.id
    },
    withdraw: messageId => computer.withdrawFromComputer(messageId),
    async age(messageId, ms) {
      const row = await prisma.chatComputerRequest.findUniqueOrThrow({ where: { messageId } })
      const earlier = (at: Date | null) => at && new Date(at.getTime() - ms)
      await prisma.chatComputerRequest.update({
        where: { messageId },
        data: { leaseExpiresAt: earlier(row.leaseExpiresAt), claimedAt: earlier(row.claimedAt) },
      })
    },
    async replies(messageId) {
      const rows = await prisma.chatMessage.findMany({ where: { clientRequestId: replyRequestId(messageId) } })
      return rows.map(row => row.content)
    },
    act(door, messageId, { action, by: computerId, claimToken = '', content = '' }) {
      answeredBy(door)
      const caller = door === 'service' ? { service: { bindingId } } : { userId: asker.get(messageId)! }
      const body = action === 'claim' ? { action, computerId } : action === 'reply' ? { action, computerId, claimToken, content } : { action, computerId, claimToken }
      return performRequestAction(caller, messageId, body)
    },
  }
}, 60_000)

afterAll(async () => {
  delete process.env.ASTRID_MESSAGES_SERVICE_BINDING
  delete process.env.ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS
  if (!prisma) return
  // The binding and its audit rows are append-only and keep their people; the rest goes.
  await prisma.chatChannel.deleteMany({ where: { id: { in: channels } } })
  await prisma.adminUser.deleteMany({ where: { user: { email: { startsWith: prefix } } } })
  await prisma.$disconnect()
})

describeServerLifecycle('on PostgreSQL', () => server)

describe('who is on the record (ADEV-1474)', () => {
  it('audits what the service does with a message, and nothing a computer does', async () => {
    const events = async (door: Door) => {
      const messageId = await server.waiting(door)
      const release = (await server.act(door, messageId, { action: 'claim', by: 'first' })).body.claimToken
      await server.act(door, messageId, { action: 'release', by: 'first', claimToken: release })
      const reply = (await server.act(door, messageId, { action: 'claim', by: 'second' })).body.claimToken
      await server.act(door, messageId, { action: 'reply', by: 'second', claimToken: reply, content: 'Two things.' })
      const rows = await prisma.runtimeBindingAuditEvent.findMany({ where: { correlationId: messageId }, orderBy: { createdAt: 'asc' } })
      return rows.map(row => row.eventType)
    }
    expect(await events('service')).toEqual(['run-started', 'run-cancelled', 'run-started', 'run-finished'])
    expect(await events('computer')).toEqual([])
  })
})
