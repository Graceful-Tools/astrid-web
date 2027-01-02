import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1377: one approved service answers Messages for a whole organization.
 *
 * Real rows, real tokens and the real routes: whose data a token reaches, when it
 * stops working, and which of two workers wins are all decided by the database.
 */
const broadcastToUsers = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/sse-utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/sse-utils')>()),
  broadcastToUsers,
}))
const enqueueJob = vi.hoisted(() => vi.fn(async () => 'queued'))
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob }))
vi.mock('@/lib/feature-flags', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/feature-flags')>()),
  isFeatureEnabled: async () => true,
}))
const brand = vi.hoisted(() => ({ shared: false }))
vi.mock('@/lib/brand/config', async importOriginal => {
  const real = await importOriginal<typeof import('@/lib/brand/config')>()
  return { ...real, get IS_ASTRID_IDENTITY() { return brand.shared } }
})

const prefix = runPrefix('messagesservice')
let prisma: PrismaClient
let enrollment: typeof import('@/lib/runtime-binding/enrollment')
let computer: typeof import('@/lib/chat-computer')
let routes: {
  checkIn: (req: NextRequest) => Promise<Response>
  act: (req: NextRequest, context: { params: Promise<{ messageId: string }> }) => Promise<Response>
  tasks: (req: NextRequest) => Promise<Response>
  create: (req: NextRequest) => Promise<Response>
  update: (req: NextRequest, context: { params: Promise<{ id: string }> }) => Promise<Response>
  task:(req: NextRequest, context: { params: Promise<{ id: string }> }) => Promise<Response>
  comment: (req: NextRequest, context: { params: Promise<{ id: string }> }) => Promise<Response>
}
let astridId: string
let claudeId: string
let admin: { userId: string }
let bindingId: string
let serviceToken: string

const person = (name: string) =>
  prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}-${Math.random().toString(36).slice(2)}@example.test`, name }) })

async function newBinding(runtimeSubjectId: string): Promise<string> {
  const binding = await enrollment.createRuntimeBinding(admin, {
    managementScope: 'deployment-business',
    runtimeKind: 'business-machine',
    runtimeSubjectId,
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
  for (const action of ['verify', 'approve', 'activate'] as const) {
    await enrollment.transitionRuntimeBinding(admin, binding.id, action)
  }
  return binding.id
}

async function login(scopes: string[]) {
  const { createOAuthClient } = await import('@/lib/oauth/oauth-client-manager')
  const { generateAccessToken } = await import('@/lib/oauth/oauth-token-manager')
  const { clientId } = await createOAuthClient({
    userId: admin.userId, name: 'Messages service', scopes, grantTypes: ['client_credentials'],
  } as Parameters<typeof createOAuthClient>[0])
  const client = await prisma.oAuthClient.findUniqueOrThrow({ where: { clientId } })
  return { clientId, token: (await generateAccessToken(client.id, admin.userId, scopes)).accessToken }
}

beforeAll(async () => {
  process.env.ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS = 'true'
  prisma = await connectAppPrisma()
  enrollment = await import('@/lib/runtime-binding/enrollment')
  computer = await import('@/lib/chat-computer')
  const { agentEmail } = await import('@/lib/brand/agent-emails')
  const ensure = async (mailbox: string, name: string) =>
    (await prisma.user.upsert({
      where: { email: agentEmail(mailbox) },
      update: { isAIAgent: true },
      create: { email: agentEmail(mailbox), name, isAIAgent: true },
    })).id
  astridId = await ensure('astrid', 'Astrid')
  claudeId = await ensure('claude', 'Claude Agent')

  const adminUser = await person('admin')
  await prisma.adminUser.create({ data: { userId: adminUser.id } })
  admin = { userId: adminUser.id }
  const service = await login(['messages:answer'])
  serviceToken = service.token
  bindingId = await newBinding(service.clientId)

  const [checkIn, act, tasks, task, comments] = await Promise.all([
    import('@/app/api/v1/chat/service/route'),
    import('@/app/api/v1/chat/service/requests/[messageId]/route'),
    import('@/app/api/v1/tasks/route'),
    import('@/app/api/v1/tasks/[id]/route'),
    import('@/app/api/v1/tasks/[id]/comments/route'),
  ])
  routes = { checkIn: checkIn.POST, act: act.POST, tasks: tasks.GET, create: tasks.POST, task: task.GET, update: task.PUT, comment: comments.POST } as unknown as typeof routes
}, 60_000)

beforeEach(async () => {
  process.env.ASTRID_MESSAGES_SERVICE_BINDING = bindingId
  brand.shared = false
  broadcastToUsers.mockClear()
  enqueueJob.mockClear()
  // A test leaves the queue empty, so another's messages are never in the way.
  await prisma.chatComputerRequest.deleteMany({ where: { forService: true } })
})

afterAll(async () => {
  delete process.env.ASTRID_MESSAGES_SERVICE_BINDING
  delete process.env.ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS
  if (!prisma) return
  // The binding and its audit rows are append-only and keep their people; the rest goes.
  const people = await prisma.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } })
  const ids = people.map(user => user.id)
  await prisma.chatChannel.deleteMany({ where: { id: { in: channels } } })
  await prisma.task.deleteMany({ where: { creatorId: { in: ids } } })
  await prisma.taskList.deleteMany({ where: { ownerId: { in: ids } } })
  await prisma.adminUser.deleteMany({ where: { userId: { in: ids } } })
  await prisma.$disconnect()
})

const channels: string[] = []
const call = (path: string, token: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { 'X-OAuth-Token': token, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
const act = async (messageId: string, body: object, token = serviceToken) => {
  const response = await routes.act(call(`/api/v1/chat/service/requests/${messageId}`, token, { workerId: 'w1', ...body }), {
    params: Promise.resolve({ messageId }),
  })
  return { status: response.status, body: await response.json() }
}
const checkIn = async (token = serviceToken) => {
  const response = await routes.checkIn(call('/api/v1/chat/service', token, {}))
  return { status: response.status, body: await response.json() }
}
const listTasks = async (token: string) => {
  const response = await routes.tasks(call('/api/v1/tasks?limit=100', token))
  return { status: response.status, titles: response.ok ? ((await response.json()).tasks as Array<{ title: string }>).map(t => t.title) : [] }
}
const record = (messageId: string, userId: string) => computer.recordForOwnComputer({ messageId, userId, sentInApp: true })

/** Someone with one private task, whose message is waiting for the service. */
async function asker(name: string) {
  const user = await person(name)
  const list = await prisma.taskList.create({ data: buildListCreate(user.id) })
  const task = await prisma.task.create({ data: buildTaskCreate(user.id, list.id, { title: `${name}'s secret` }) })
  const channel = await prisma.chatChannel.create({ data: { virtualKey: `virtual-chat:${user.id}:my-tasks` } })
  channels.push(channel.id)
  const message = await prisma.chatMessage.create({
    data: { channelId: channel.id, authorId: user.id, content: `What is on ${name}'s list?` },
  })
  await record(message.id, user.id)
  return { userId: user.id, taskId: task.id, taskTitle: task.title, channelId: channel.id, messageId: message.id }
}
const state = async (who: { userId: string; channelId: string }) =>
  (await computer.getComputerStatus(who.userId, who.channelId)).requests[0]?.state

describe('answering for everyone, each with only their own data (ADEV-1377)', () => {
  it("answers two people, and reads neither one's tasks with the other's token", async () => {
    const [ana, ben] = [await asker('Ana'), await asker('Ben')]

    const waiting = await checkIn()
    expect(waiting.status).toBe(200)
    expect(waiting.body.pending.map((m: { messageId: string }) => m.messageId)).toEqual([ana.messageId, ben.messageId])
    // The words come with the claim, which is on the record.
    expect(JSON.stringify(waiting.body)).not.toContain('list?')

    for (const [me, other] of [[ana, ben], [ben, ana]]) {
      const claim = await act(me.messageId, { action: 'claim' })
      expect(claim.status).toBe(200)
      expect(claim.body).toMatchObject({ person: { id: me.userId }, agent: { id: astridId }, message: { id: me.messageId } })
      expect(claim.body.accessToken).toMatch(/^astrid_msg_[0-9a-f]{64}$/)

      const seen = await listTasks(claim.body.accessToken)
      expect(seen).toEqual({ status: 200, titles: [me.taskTitle] })
      const theirs = await routes.task(call(`/api/v1/tasks/${other.taskId}`, claim.body.accessToken), {
        params: Promise.resolve({ id: other.taskId }),
      })
      expect(theirs.status).toBeGreaterThanOrEqual(403)
      expect(JSON.stringify(await theirs.json())).not.toContain(other.taskTitle)

      const reply = await act(me.messageId, { action: 'reply', claimToken: claim.body.claimToken, content: seen.titles.join(', ') })
      expect(reply.status).toBe(201)
      expect(reply.body.message).toMatchObject({ authorId: astridId, channelId: me.channelId, content: me.taskTitle })
    }
    expect((await checkIn()).body.pending).toEqual([])
  })

  it('signs what it writes as the assistant, not as the person', async () => {
    const ana = await asker('Ana')
    const { accessToken } = (await act(ana.messageId, { action: 'claim' })).body
    const response = await routes.comment(call(`/api/v1/tasks/${ana.taskId}/comments`, accessToken, { content: 'Noted.' }), {
      params: Promise.resolve({ id: ana.taskId }),
    })
    expect(response.status).toBeLessThan(300)
    const [comment] = await prisma.comment.findMany({ where: { taskId: ana.taskId, content: 'Noted.' } })
    expect(comment.authorId).toBe(astridId)
  })

  it("changes a task with the person's access, never with the assistant's own", async () => {
    const [ana, ben] = [await asker('Ana'), await asker('Ben')]
    // The assistant is on Ben's list, and Ana is not. Ana's other list does not have the assistant.
    const bens = await prisma.task.findUniqueOrThrow({ where: { id: ben.taskId }, select: { lists: { select: { id: true } } } })
    await prisma.listMember.create({ data: { listId: bens.lists[0].id, userId: astridId, role: 'member' } })
    const anas = await prisma.taskList.create({ data: buildListCreate(ana.userId) })
    const { accessToken } = (await act(ana.messageId, { action: 'claim' })).body
    const move = (listId: string) =>
      routes.update(call(`/api/v1/tasks/${ana.taskId}`, accessToken, { listIds: [listId] }, 'PUT'), { params: Promise.resolve({ id: ana.taskId }) })
    const listsNow = async () =>
      (await prisma.task.findUniqueOrThrow({ where: { id: ana.taskId }, select: { lists: { select: { id: true } } } })).lists.map(l => l.id)

    expect((await move(bens.lists[0].id)).status).toBe(403)
    expect(await listsNow()).not.toContain(bens.lists[0].id)
    expect((await move(anas.id)).status).toBe(200)
    expect(await listsNow()).toEqual([anas.id])
  })

  it("creates a task that is the person's, and says the assistant made it", async () => {
    const ana = await asker('Ana')
    const list = await prisma.taskList.create({ data: buildListCreate(ana.userId) })
    const { accessToken } = (await act(ana.messageId, { action: 'claim' })).body
    const response = await routes.create(call('/api/v1/tasks', accessToken, { title: 'Call the plumber', listIds: [list.id] }))
    expect(response.status).toBeLessThan(300)
    const { task } = await response.json()
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ creatorId: ana.userId })
    const activity = await prisma.comment.findFirstOrThrow({ where: { taskId: task.id, authorId: null } })
    const assistant = await prisma.user.findUniqueOrThrow({ where: { id: astridId } })
    expect(activity.content).toContain(assistant.name)
    expect(activity.content).not.toContain('Ana')
  })

  it('writes who was answered to the audit trail, and not what was said', async () => {
    const ana = await asker('Ana')
    const claim = await act(ana.messageId, { action: 'claim' })
    await act(ana.messageId, { action: 'reply', claimToken: claim.body.claimToken, content: 'Private answer' })
    const events = await prisma.runtimeBindingAuditEvent.findMany({
      where: { bindingId, correlationId: ana.messageId }, orderBy: { createdAt: 'asc' },
    })
    expect(events.map(event => event.eventType)).toEqual(['run-started', 'run-finished'])
    expect(events[0].details).toMatchObject({ onBehalfOfUserId: ana.userId, workerId: 'w1' })
    expect(JSON.stringify(events)).not.toMatch(/Private answer|list\?/)
    expect(JSON.stringify(events)).not.toContain(claim.body.accessToken)
  })
})

describe("a message's token dies with its claim (ADEV-1377)", () => {
  const claimed = async () => {
    const who = await asker('Ana')
    const { claimToken, accessToken } = (await act(who.messageId, { action: 'claim' })).body
    expect((await listTasks(accessToken)).status).toBe(200)
    return { ...who, claimToken, accessToken }
  }

  it('when the reply is posted', async () => {
    const held = await claimed()
    await act(held.messageId, { action: 'reply', claimToken: held.claimToken, content: 'Done' })
    expect((await listTasks(held.accessToken)).status).toBe(401)
  })

  it('when the claim is released, and the next claim gets a new one', async () => {
    const held = await claimed()
    expect((await act(held.messageId, { action: 'release', claimToken: held.claimToken })).status).toBe(200)
    expect((await listTasks(held.accessToken)).status).toBe(401)
    const again = await act(held.messageId, { action: 'claim', workerId: 'w2' })
    expect((await listTasks(held.accessToken)).status).toBe(401)
    expect((await listTasks(again.body.accessToken)).status).toBe(200)
  })

  it('when the lease runs out, and a heartbeat cannot bring it back', async () => {
    const held = await claimed()
    await prisma.chatComputerRequest.update({ where: { messageId: held.messageId }, data: { leaseExpiresAt: new Date(Date.now() - 1) } })
    expect((await listTasks(held.accessToken)).status).toBe(401)
    expect((await act(held.messageId, { action: 'heartbeat', claimToken: held.claimToken })).status).toBe(409)
    expect((await act(held.messageId, { action: 'reply', claimToken: held.claimToken, content: 'late' })).status).toBe(409)
  })

  it('ten minutes after the claim, however often it is renewed', async () => {
    const held = await claimed()
    const nearlyOver = new Date(Date.now() - 10 * 60_000 + 5_000)
    await prisma.chatComputerRequest.update({ where: { messageId: held.messageId }, data: { claimedAt: nearlyOver } })
    const renewed = await act(held.messageId, { action: 'heartbeat', claimToken: held.claimToken })
    expect(renewed.status).toBe(200)
    expect(Date.parse(renewed.body.leaseExpiresAt)).toBe(nearlyOver.getTime() + 10 * 60_000)
  })

  it('when the setting is taken away', async () => {
    const held = await claimed()
    delete process.env.ASTRID_MESSAGES_SERVICE_BINDING
    expect((await listTasks(held.accessToken)).status).toBe(401)
  })

  it('and never reaches the service routes, or a route it was not given', async () => {
    const held = await claimed()
    expect((await checkIn(held.accessToken)).status).toBe(403)
    const { POST: createClient } = await import('@/app/api/v1/oauth/clients/route')
    const minted = await (createClient as unknown as (req: NextRequest) => Promise<Response>)(
      call('/api/v1/oauth/clients', held.accessToken, { name: 'mine', scopes: ['tasks:read'] }),
    )
    expect(minted.status).toBeGreaterThanOrEqual(401)
    expect(await prisma.oAuthClient.count({ where: { userId: held.userId } })).toBe(0)
  })
})

describe('one answer to a message (ADEV-1377)', () => {
  it('gives two workers one claim, and one reply', async () => {
    const ana = await asker('Ana')
    const claims = await Promise.all(['w1', 'w2', 'w3'].map(workerId => act(ana.messageId, { action: 'claim', workerId })))
    expect(claims.map(claim => claim.status).sort()).toEqual([200, 409, 409])
    const { claimToken } = claims.find(claim => claim.status === 200)!.body
    const replies = await Promise.all([1, 2].map(() => act(ana.messageId, { action: 'reply', claimToken, content: 'One' })))
    expect(replies.map(reply => reply.status).sort()).toEqual([200, 201])
    expect(await prisma.chatMessage.count({ where: { channelId: ana.channelId, authorId: astridId } })).toBe(1)
    // One that never held it does not get to read the answer.
    expect((await act(ana.messageId, { action: 'reply', claimToken: 'guess', content: 'x' })).status).toBe(409)
  })

  it('keeps the provider, the on-device model and the own computer out of it, even while it is down', async () => {
    const ana = await asker('Ana')
    await prisma.user.update({
      where: { id: ana.userId },
      data: {
        mcpSettings: JSON.stringify({ agentModes: { astrid: 'polling' }, apiKeys: { claude: { encrypted: 'x' } } }),
        aiAssistantSettings: JSON.stringify({ defaultAgentId: 'apple-foundation-model' }),
      },
    })
    await enrollment.transitionRuntimeBinding(admin, bindingId, 'suspend')
    try {
      const { handOffAstridReply } = await import('@/lib/astrid-handoff')
      expect(
        await handOffAstridReply({ channelId: ana.channelId, userId: ana.userId, messageId: ana.messageId, content: 'hi', sentInApp: true }),
      ).toEqual({ ok: true, dispatched: 'messages-service' })
      expect(enqueueJob).not.toHaveBeenCalled()
      expect(await computer.checkIn({ userId: ana.userId, computerId: 'mac' })).toMatchObject({ enabled: false, pending: [] })
      expect(await computer.claimRequest({ userId: ana.userId, computerId: 'mac', messageId: ana.messageId })).toMatchObject({ status: 404 })
      const { POST } = await import('@/app/api/v1/chat/channels/[channelId]/agent-response/route')
      const { generateAccessToken } = await import('@/lib/oauth/oauth-token-manager')
      const app = await prisma.oAuthClient.findUniqueOrThrow({ where: { clientId: (await login(['chat:write'])).clientId } })
      const { accessToken } = await generateAccessToken(app.id, ana.userId, ['chat:write'])
      const onDevice = await (POST as unknown as typeof routes.act)(
        call(`/api/v1/chat/channels/${ana.channelId}/agent-response`, accessToken, { content: 'From the phone' }),
        { params: Promise.resolve({ channelId: ana.channelId }) } as never,
      )
      expect(onDevice.status).toBe(409)
      expect(await prisma.chatMessage.count({ where: { channelId: ana.channelId, authorId: astridId } })).toBe(0)
    } finally {
      await enrollment.transitionRuntimeBinding(admin, bindingId, 'activate')
    }
  })

  it('leaves a mention of another agent to that agent', async () => {
    const ana = await person('Ana')
    const list = await prisma.taskList.create({ data: buildListCreate(ana.id) })
    const channel = await prisma.chatChannel.create({ data: { listId: list.id } })
    channels.push(channel.id)
    const say = (content: string) => prisma.chatMessage.create({ data: { channelId: channel.id, authorId: ana.id, content } })
    const toClaude = await say(`@[Claude](${claudeId}) run this`)
    expect(await record(toClaude.id, ana.id)).toMatchObject({ recorded: false, handledAgentIds: [astridId] })
    const toAstrid = await say(`@[Astrid](${astridId}) help`)
    expect(await record(toAstrid.id, ana.id)).toMatchObject({ recorded: true, by: 'service' })
    // Mentions nobody: hers once the client asks for her (ADEV-1561).
    const plain = await say('what is due?')
    expect(await record(plain.id, ana.id)).toMatchObject({ recorded: false })
    const { handOffAstridReply } = await import('@/lib/astrid-handoff')
    const handoff = { channelId: channel.id, userId: ana.id, messageId: plain.id, content: 'what is due?', sentInApp: true }
    expect(await handOffAstridReply(handoff)).toEqual({ ok: true, dispatched: 'messages-service' })
  })
})

describe('approval decides whether it may work (ADEV-1377)', () => {
  it('stops new claims, replies and tokens the moment it is suspended', async () => {
    const [ana, ben] = [await asker('Ana'), await asker('Ben')]
    const held = (await act(ana.messageId, { action: 'claim' })).body
    await enrollment.transitionRuntimeBinding(admin, bindingId, 'suspend')
    try {
      expect(await checkIn()).toMatchObject({ status: 403, body: { reason: 'binding-not-active' } })
      expect((await act(ben.messageId, { action: 'claim' })).status).toBe(403)
      expect((await act(ana.messageId, { action: 'reply', claimToken: held.claimToken, content: 'x' })).status).toBe(403)
      expect((await listTasks(held.accessToken)).status).toBe(401)
      expect(await state(ben)).toBe('offline')
    } finally {
      await enrollment.transitionRuntimeBinding(admin, bindingId, 'activate')
    }
    expect((await act(ben.messageId, { action: 'claim' })).status).toBe(200)
  })

  it('a claim that was let in before the suspension is still refused by the row lock', async () => {
    const ana = await asker('Ana')
    await enrollment.transitionRuntimeBinding(admin, bindingId, 'suspend')
    try {
      await expect(
        computer.claimRequest({ service: { bindingId }, computerId: 'w1', messageId: ana.messageId }),
      ).rejects.toThrow(/not active/)
      expect(await prisma.chatComputerRequest.findUniqueOrThrow({ where: { messageId: ana.messageId } })).toMatchObject({ claimToken: null })
    } finally {
      await enrollment.transitionRuntimeBinding(admin, bindingId, 'activate')
    }
  })

  it('refuses a client the binding does not name, and one that can do more than answer', async () => {
    const stranger = await login(['messages:answer'])
    expect(await checkIn(stranger.token)).toMatchObject({ status: 403, body: { reason: 'principal-not-runtime' } })
    const wide = await login(['messages:answer', 'tasks:read'])
    process.env.ASTRID_MESSAGES_SERVICE_BINDING = await newBinding(wide.clientId)
    expect(await checkIn(wide.token)).toMatchObject({ status: 403, body: { reason: 'service-client-too-broad' } })
    // Nor does the wide one read its owner's tasks.
    expect((await listTasks(wide.token)).status).toBe(403)
    // Narrowed since, but the token from before still works, so it still could.
    await prisma.oAuthClient.update({ where: { clientId: wide.clientId }, data: { scopes: ['messages:answer'] } })
    const { generateAccessToken } = await import('@/lib/oauth/oauth-token-manager')
    const { id } = await prisma.oAuthClient.findUniqueOrThrow({ where: { clientId: wide.clientId } })
    const { accessToken: narrow } = await generateAccessToken(id, admin.userId, ['messages:answer'])
    expect(await checkIn(narrow)).toMatchObject({ status: 403, body: { reason: 'service-client-too-broad' } })
    await prisma.oAuthToken.updateMany({ where: { clientId: id, scopes: { has: 'tasks:read' } }, data: { revokedAt: new Date() } })
    expect((await checkIn(narrow)).status).toBe(200)
  })

  it('writes one refusal a minute for a service that keeps asking, and none for a stranger', async () => {
    const stranger = await login(['messages:answer'])
    const denials = () => prisma.runtimeBindingAuditEvent.count({ where: { bindingId, eventType: 'claim-denied' } })
    await enrollment.transitionRuntimeBinding(admin, bindingId, 'suspend')
    try {
      await checkIn()
      const before = await denials()
      for (let i = 0; i < 3; i++) expect((await checkIn()).status).toBe(403)
      for (let i = 0; i < 3; i++) expect((await checkIn(stranger.token)).status).toBe(403)
      expect(before).toBeGreaterThan(0)
      expect(await denials()).toBe(before)
    } finally {
      await enrollment.transitionRuntimeBinding(admin, bindingId, 'activate')
    }
  })

  it('refuses a binding approved for boards only', async () => {
    const other = await login(['messages:answer'])
    const id = await newBinding(other.clientId)
    await prisma.runtimeBinding.update({ where: { id }, data: { answersMessages: false } })
    process.env.ASTRID_MESSAGES_SERVICE_BINDING = id
    expect(await checkIn(other.token)).toMatchObject({ status: 403, body: { reason: 'messages-not-approved' } })
  })

  it("gives the service's own login nobody's tasks", async () => {
    expect((await listTasks(serviceToken)).status).toBe(403)
  })
})

describe('what people see (ADEV-1377)', () => {
  it('waits, works, and says so when nobody has answered', async () => {
    const ana = await asker('Ana')
    await checkIn()
    expect(await computer.getComputerStatus(ana.userId, ana.channelId)).toMatchObject({ enabled: false, answeredBy: 'service' })
    expect(await state(ana)).toBe('waiting')
    // Up, but it has left this one for more than two minutes.
    await prisma.chatComputerRequest.update({ where: { messageId: ana.messageId }, data: { createdAt: new Date(Date.now() - 3 * 60_000) } })
    expect(await state(ana)).toBe('offline')
    await act(ana.messageId, { action: 'claim' })
    expect(await state(ana)).toBe('working')
  })

  it('says so when the service has stopped calling', async () => {
    const ana = await asker('Ana')
    await prisma.runtimeBinding.update({ where: { id: bindingId }, data: { messagesSeenAt: new Date(Date.now() - 3 * 60_000) } })
    expect(await state(ana)).toBe('offline')
  })

  it('puts a message it gave back behind the ones it has not tried', async () => {
    const [ana, ben] = [await asker('Ana'), await asker('Ben')]
    const claim = await act(ana.messageId, { action: 'claim' })
    await act(ana.messageId, { action: 'release', claimToken: claim.body.claimToken })
    expect((await checkIn()).body.pending.map((m: { messageId: string }) => m.messageId)).toEqual([ben.messageId, ana.messageId])
  })
})

describe('off, everything is as it was (ADEV-1377)', () => {
  it.each([
    ['the setting is not there', () => { delete process.env.ASTRID_MESSAGES_SERVICE_BINDING }],
    ['it is the shared hosted service', () => { brand.shared = true }],
    ['it is not a single-business deployment', () => { process.env.ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS = 'false' }],
  ])('when %s', async (_name, turnOff) => {
    try {
      turnOff()
      expect((await checkIn()).status).toBe(404)
      const { createOAuthClient } = await import('@/lib/oauth/oauth-client-manager')
      const asked = await createOAuthClient({
        userId: admin.userId, name: 'x', scopes: ['messages:answer', 'tasks:read'], grantTypes: ['client_credentials'],
      } as Parameters<typeof createOAuthClient>[0])
      const dedicated = process.env.ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS === 'true'
      expect(asked.scopes).toEqual(dedicated ? ['messages:answer', 'tasks:read'] : ['tasks:read'])
      const ana = await asker('Ana')
      expect(await prisma.chatComputerRequest.count({ where: { messageId: ana.messageId } })).toBe(0)
      expect(await record(ana.messageId, ana.userId)).toEqual({ chosen: false })
      expect(await computer.getComputerStatus(ana.userId, null)).toEqual({
        enabled: false, computer: { online: false, lastSeenAt: null, name: null, harness: null }, requests: [],
      })
    } finally {
      process.env.ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS = 'true'
    }
  })
})
