import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_LIST_COLOR } from '@/lib/brand/colors'
import type { Prisma8Client } from '@/lib/prisma8'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectBothClients, runPrefix } from './support/db'

/**
 * ADEV-1726: chat, and where pushes are sent, on Prisma 8. Seeded and checked with Prisma 7, so each
 * query is held to the rows and the shapes it had before it moved. Who waits in an agent's inbox is
 * agent-queue-chat-adev-1283.test.ts.
 */
const caller = vi.hoisted(() => ({ userId: '', email: '' }))
const signedIn = vi.hoisted(() => () => ({
  userId: caller.userId, source: 'session', scopes: ['*'], isAIAgent: false,
  user: { id: caller.userId, email: caller.email, name: null, isAIAgent: false },
}))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: async () => signedIn(),
}))
vi.mock('@/lib/agent-protocol', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/agent-protocol')>()),
  authenticateAgentRequest: async () => signedIn(),
}))
vi.mock('@/lib/session-utils', () => ({ getUnifiedSession: async () => ({ user: { id: caller.userId, email: caller.email } }) }))
const broadcast = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}))
vi.mock('@/lib/sse-utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/sse-utils')>()),
  broadcastToUsers: broadcast,
}))

const prefix = runPrefix('prisma8-chat')
const ORG = 890_000_000 + (process.pid % 100_000)

type Person = { id: string; email: string }
let prisma: PrismaClient
let db: Prisma8Client
let access: typeof import('@/lib/chat-access')
let owner: Person, member: Person, projectMember: Person, outsider: Person, inOrg: Person, agent: Person
/** A list in a project, with one seat. */
let home: { listId: string; channelId: string }

const person = (name: string, over: object = {}): Promise<Person> =>
  prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}@example.test`, name, ...over }) })
const as = ({ id, email }: Person) => { caller.userId = id; caller.email = email }
const channelFor = async (data: Parameters<typeof buildListCreate>[1]) => {
  const list = await prisma.taskList.create({ data: buildListCreate(owner.id, data) })
  return { listId: list.id, channelId: (await prisma.chatChannel.create({ data: { listId: list.id, name: list.name } })).id }
}
const say = (channelId: string, author: Person, content: string, over: object = {}) =>
  prisma.chatMessage.create({ data: { channelId, authorId: author.id, content, ...over } })
/** Minute 1, 2, 3… of the last hour, so a test can say what was sent before what. */
const hourAgo = Date.now() - 3_600_000
const at = (minute: number) => ({ createdAt: new Date(hourAgo + minute * 60_000) })
const fileOf = (uploader: Person, name: string) => prisma.secureFile.create({
  data: { blobUrl: `https://example.test/${prefix}/${name}`, originalName: name, mimeType: 'image/png', fileSize: 1, uploadedBy: uploader.id },
})

const AUTHOR = { select: { id: true, name: true, email: true, image: true, isAIAgent: true, aiAgentType: true } }
const FILES = { select: { id: true, originalName: true, mimeType: true, fileSize: true, createdAt: true } }
const asBefore = (id: string) =>
  prisma.chatMessage.findUnique({ where: { id }, include: { author: AUTHOR, secureFiles: FILES } })
const wire = (value: unknown) => JSON.parse(JSON.stringify(value))

const request = (path: string, method = 'GET', body?: unknown) =>
  new NextRequest(`http://localhost${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const inChannel = (channelId: string) => ({ params: Promise.resolve({ channelId }) })
const byId = (id: string) => ({ params: Promise.resolve({ id }) })

beforeAll(async () => {
  // The older browser route stores its keys encrypted. A key for this run only.
  vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32))
  ;({ prisma, db } = await connectBothClients())
  access = await import('@/lib/chat-access')
  ;[owner, member, projectMember, outsider, inOrg, agent] = [
    await person('owner'), await person('member'), await person('project-member'), await person('outsider'),
    await person('in-org'), await person('agent', { isAIAgent: true, aiAgentType: 'openclaw_worker' }),
  ]
  const project = await prisma.project.create({
    data: { name: `${prefix} home`, color: DEFAULT_LIST_COLOR, ownerId: owner.id, members: { create: { userId: projectMember.id, role: 'member' } } },
  })
  home = await channelFor({
    project: { connect: { id: project.id } },
    listMembers: { create: [{ userId: member.id, role: 'member' }] },
  })
}, 60_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  if (!prisma) return
  const users = (await prisma.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } })).map(user => user.id)
  // A message's author cannot be deleted before the message, and a personal channel has no list to go with.
  await prisma.chatMessage.deleteMany({ where: { authorId: { in: users } } })
  await prisma.chatChannel.deleteMany({ where: { OR: users.map(id => ({ virtualKey: { startsWith: `virtual-chat:${id}:` } })) } })
  await prisma.secureFile.deleteMany({ where: { uploadedBy: { in: users } } })
  await cleanupPrefix(prisma, prefix)
  await prisma.gitHubInstallation.deleteMany({ where: { id: ORG } })
  await prisma.$disconnect()
})

beforeEach(() => {
  broadcast.mockClear()
  as(owner)
})

describe('shared shapes', () => {
  it('give a message, and who is on its list, exactly as Prisma 7 does', async () => {
    const shapes = await import('@/lib/prisma8-shapes')
    const { LIST_PEOPLE_SELECT } = await import('@/lib/list-people')
    const { TASK_ACCESS_PROJECT } = await import('@/services/task-access')
    const { id } = await say(home.channelId, member, 'with a file')
    await prisma.secureFile.update({ where: { id: (await fileOf(member, 'shape')).id }, data: { chatMessageId: id } })

    const message = await asBefore(id)
    expect(message?.secureFiles).toHaveLength(1)
    expect(await shapes.chatMessageFull(db.orm.public).where({ id }).first()).toEqual(message)

    const where = { id: home.channelId }
    const channels = db.orm.public.ChatChannel.where(where)
    expect(await channels.include('list', shapes.listPeople(db.orm.public)).first())
      .toEqual(await prisma.chatChannel.findUnique({ where, include: { list: { select: LIST_PEOPLE_SELECT } } }))
    expect(await channels.include('list', shapes.listForAccess(db.orm.public)).first())
      .toEqual(await prisma.chatChannel.findUnique({
        where, include: { list: { include: { listMembers: true, project: TASK_ACCESS_PROJECT } } },
      }))
  })
})

describe('who may open a channel', () => {
  it('is the same answer one at a time and all at once', async () => {
    await prisma.gitHubInstallation.create({ data: { id: ORG, accountLogin: `${prefix}-org`, accountType: 'Organization' } })
    await prisma.gitHubInstallationAccess.create({ data: { userId: inOrg.id, installationId: ORG } })
    const project = await prisma.project.create({
      data: { name: `${prefix} org`, color: DEFAULT_LIST_COLOR, ownerId: owner.id, githubInstallationId: ORG },
    })
    const open = { privacy: 'PUBLIC' as const, publicListType: 'collaborative' }
    const channels = {
      home: home.channelId,
      public: (await channelFor(open)).channelId,
      copyOnly: (await channelFor({ ...open, publicListType: 'copy_only' })).channelId,
      orgPublic: (await channelFor({ ...open, project: { connect: { id: project.id } } })).channelId,
      personal: (await prisma.chatChannel.create({ data: { virtualKey: `virtual-chat:${outsider.id}:my-tasks` } })).id,
      gone: 'no-such-channel',
    }
    const everyone = { owner, member, projectMember, outsider, inOrg }
    const asked = Object.entries(everyone).flatMap(([name, { id: userId }]) =>
      Object.entries(channels).map(([channel, channelId]) => ({ name, channel, channelId, userId })))

    const together = await access.canAccessChatChannels(asked)
    const opens = (who: string) => asked.filter(({ name }, i) => name === who && together[i]).map(({ channel }) => channel)
    expect(Object.fromEntries(Object.keys(everyone).map(name => [name, opens(name)]))).toEqual({
      owner: ['home', 'public', 'copyOnly', 'orgPublic'],
      member: ['home', 'public'],
      projectMember: ['home', 'public'],
      outsider: ['public', 'personal'],
      inOrg: ['public', 'orgPublic'],
    })
    for (const [i, { channelId, userId }] of asked.entries()) {
      expect(await access.canAccessChatChannel(channelId, userId)).toBe(together[i])
    }

    expect((await access.getChatChannelRecipients(home.channelId)).sort()).toEqual([owner.id, member.id, projectMember.id].sort())
    expect(await access.getChatChannelRecipients(channels.personal)).toEqual([outsider.id])
    expect(await access.getChatChannelRecipients(channels.gone)).toEqual([])
  })

  it('opens or makes the channel over HTTP, and refuses a stranger', async () => {
    const { POST } = await import('@/app/api/v1/chat/channels/route')
    const open = (body: object) => POST(request('/api/v1/chat/channels', 'POST', body))
    const list = await prisma.taskList.create({ data: buildListCreate(owner.id, { name: 'Fresh' }) })

    const made = await (await open({ listId: list.id })).json()
    expect(made.channel).toEqual(wire(await prisma.chatChannel.findUnique({ where: { listId: list.id } })))
    expect(made.channel.name).toBe('Fresh')
    expect(await (await open({ listId: list.id })).json()).toEqual(made)
    expect((await open({ listId: 'no-such-list' })).status).toBe(404)

    as(projectMember)
    expect((await (await open({ listId: home.listId })).json()).channel.id).toBe(home.channelId)
    as(outsider)
    expect((await open({ listId: home.listId })).status).toBe(403)
  })
})

describe('messages', () => {
  const routes = async () => ({
    ...(await import('@/app/api/v1/chat/channels/[channelId]/messages/route')),
    one: await import('@/app/api/v1/chat/messages/[id]/route'),
  })

  it('page backwards through one channel, oldest first on the page', async () => {
    const { fetchChatMessagePage } = await import('@/lib/chat-message-page')
    const { channelId } = await channelFor({})
    for (const minute of [1, 2, 3, 4, 5]) await say(channelId, owner, `m${minute}`, at(minute))
    await say(home.channelId, owner, 'elsewhere', at(3))

    const words = ({ messages }: { messages: Array<Record<string, unknown>> }) => messages.map(message => message.content)
    const newest = await fetchChatMessagePage({ channelId, limit: 2 })
    expect(words(newest)).toEqual(['m4', 'm5'])
    expect(newest).toMatchObject({ hasMore: true, nextCursor: at(4).createdAt.toISOString() })
    const next = await fetchChatMessagePage({ channelId, limit: 2, before: newest.nextCursor })
    expect(words(next)).toEqual(['m2', 'm3'])
    const last = await fetchChatMessagePage({ channelId, limit: 2, before: next.nextCursor })
    expect(words(last)).toEqual(['m1'])
    expect(last).toMatchObject({ hasMore: false, nextCursor: null })
  })

  it('are sent once for one clientRequestId, with the file the sender uploaded', async () => {
    const { POST } = await routes()
    const file = await fileOf(owner, 'mine')
    const send = () => POST(
      request('/api/v1/chat/messages', 'POST', { content: ' Hello ', fileId: file.id, clientRequestId: `${prefix}-send` }),
      inChannel(home.channelId),
    )
    const first = await send()
    expect(first.status).toBe(201)
    const { message } = await first.json()
    const saved = await asBefore(message.id)
    expect(message).toEqual(wire(saved))
    expect(saved).toMatchObject({ content: 'Hello', type: 'TEXT', authorId: owner.id, secureFiles: [{ id: file.id }] })
    const [told, event] = broadcast.mock.calls[0] as [string[], { data: { message: unknown } }]
    expect(told.sort()).toEqual([member.id, projectMember.id].sort())
    expect(event.data.message).toEqual(expect.objectContaining({ id: message.id }))

    const again = await send()
    expect(again.status).toBe(200)
    expect((await again.json()).message).toEqual(message)
    expect(await prisma.chatMessage.count({ where: { clientRequestId: `${prefix}-send` } })).toBe(1)
  })

  it("never take another person's file", async () => {
    const { POST } = await routes()
    const file = await fileOf(outsider, 'theirs')
    const response = await POST(
      request('/api/v1/chat/messages', 'POST', { content: 'look', fileId: file.id }), inChannel(home.channelId))
    expect(response.status).toBe(201)
    expect((await response.json()).message.secureFiles).toEqual([])
    expect((await prisma.secureFile.findUnique({ where: { id: file.id } }))?.chatMessageId).toBeNull()
  })

  it('are read and edited one at a time, and deleted by their author or an admin only', async () => {
    const { one } = await routes()
    const [kept, mine] = [await say(home.channelId, member, 'kept'), await say(home.channelId, member, 'mine')]
    const path = `/api/v1/chat/messages/${mine.id}`
    const edit = () => one.PUT(request(path, 'PUT', { content: 'changed' }), byId(mine.id))
    const remove = () => one.DELETE(request(path, 'DELETE'), byId(mine.id))
    const words = async (id: string) => (await prisma.chatMessage.findUnique({ where: { id } }))?.content

    expect((await (await one.GET(request(path), byId(mine.id))).json()).message).toEqual(wire(await asBefore(mine.id)))
    expect((await edit()).status).toBe(403)
    as(projectMember)
    expect((await remove()).status).toBe(403)
    as(outsider)
    expect((await remove()).status).toBe(404)
    expect(await words(mine.id)).toBe('mine')

    as(member)
    const edited = await edit()
    expect(edited.status).toBe(200)
    const after = await asBefore(mine.id)
    expect((await edited.json()).message).toEqual(wire(after))
    expect(after?.content).toBe('changed')
    expect(after!.updatedAt.getTime()).toBeGreaterThan(mine.updatedAt.getTime())

    as(owner)
    expect((await remove()).status).toBe(200)
    expect((await remove()).status).toBe(404)
    expect(await words(mine.id)).toBeUndefined()
    expect(await words(kept.id)).toBe('kept')
  })

  it('from an agent are saved and answered as before, and once', async () => {
    const { POST } = await import('@/app/api/v1/agent/chat/[channelId]/messages/route')
    const { listId, channelId } = await channelFor({ listMembers: { create: [{ userId: agent.id, role: 'member' }] } })
    expect(listId).toBeTruthy()
    const question = await say(channelId, owner, 'did it ship?')
    as(agent)
    const send = (body: object) => POST(request('/api/v1/agent/chat', 'POST', body), inChannel(channelId))
    const reply = { content: 'Yes', replyToId: question.id, clientRequestId: `${prefix}-agent` }
    const { message } = await (await send(reply)).json()
    const { secureFiles: _none, ...saved } = (await asBefore(message.id))!
    expect(message).toEqual(wire(saved))
    expect(saved).toMatchObject({ replyToId: question.id, type: 'MARKDOWN', authorId: agent.id })

    const again = await send(reply)
    expect([again.status, (await again.json()).message]).toEqual([200, message])
    const elsewhere = await say(home.channelId, owner, 'another channel')
    expect((await send({ content: 'Yes', replyToId: elsewhere.id })).status).toBe(400)
  })

  it('from a device model are posted as Astrid', async () => {
    const { POST } = await import('@/app/api/v1/chat/channels/[channelId]/agent-response/route')
    const { ASTRID_EMAIL } = await import('@/lib/astrid-agent')
    const astrid = await prisma.user.upsert({
      where: { email: ASTRID_EMAIL }, update: { isAIAgent: true }, create: { email: ASTRID_EMAIL, name: 'Astrid', isAIAgent: true },
    })
    const post = () => POST(request('/api/v1/chat', 'POST', { content: 'From the phone' }), inChannel(home.channelId))
    expect((await post()).status).toBe(403)
    await prisma.user.update({
      where: { id: owner.id }, data: { aiAssistantSettings: JSON.stringify({ defaultAgentId: 'apple-foundation-model' }) },
    })
    const response = await post()
    expect(response.status).toBe(201)
    const { message } = await response.json()
    const { secureFiles: _none, ...saved } = (await asBefore(message.id))!
    expect(message).toEqual(wire(saved))
    expect(saved.authorId).toBe(astrid.id)
    // Astrid outlives this suite, so her message goes now.
    await prisma.chatMessage.delete({ where: { id: message.id } })
  })

  it('tell the agent they mention, and not the sender', async () => {
    const { dispatchChatMentions } = await import('@/lib/chat-mention-dispatch')
    const content = `@[Agent](${agent.id}) and @[Me](${owner.id}), see this`
    const { id: messageId } = await say(home.channelId, owner, content)
    expect(await dispatchChatMentions({ content, channelId: home.channelId, messageId, sender: { id: owner.id, name: 'owner' } }))
      .toEqual({ agentMentioned: true })
    expect(broadcast.mock.calls).toMatchObject([[
      [agent.id], { type: 'chat_mention', data: { listId: home.listId, messageId, mentionedAgentId: agent.id } },
    ]])
  })
})

describe('whose message it is (ADEV-1561)', () => {
  let whose: typeof import('@/lib/astrid-agent/whose-message')
  let her: Person
  beforeAll(async () => {
    whose = await import('@/lib/astrid-agent/whose-message')
    her = await person('her', { isAIAgent: true, aiAgentType: 'astrid_agent' })
  })

  it('answers her question only right after it, or as a reply to it', async () => {
    const { channelId } = await channelFor({})
    const question = await say(channelId, her, 'Want me to add Plank?', at(1))
    const yes = await say(channelId, owner, 'Yes', at(2))
    await say(home.channelId, owner, 'noise in another channel', at(1))
    expect(await whose.answersHerQuestion(yes)).toBe(true)

    const late = await say(channelId, owner, 'Yes', at(3))
    expect(await whose.answersHerQuestion(late)).toBe(false)
    expect(await whose.answersHerQuestion({ ...late, replyToId: question.id })).toBe(true)
    // A reply to a message of some other channel answers nothing here.
    expect(await whose.answersHerQuestion({ ...late, channelId: home.channelId, replyToId: question.id })).toBe(false)
  })

  it('needs a plain yes from somebody alone, and her name in company', async () => {
    const alone = await channelFor({ listMembers: { create: [{ userId: agent.id, role: 'member' }] } })
    const shared = await channelFor({ listMembers: { create: [{ userId: member.id, role: 'member' }] } })
    expect(await whose.mustMentionHer({ listId: null })).toBe(false)
    expect(await whose.mustMentionHer({ listId: alone.listId })).toBe(false)
    expect(await whose.mustMentionHer({ listId: alone.listId, mentioned: true })).toBe(true)
    expect(await whose.mustMentionHer({ listId: shared.listId })).toBe(true)
    expect(await whose.mustMentionHer({ listId: 'no-such-list' })).toBe(true)

    // The project's people are company too, and its agents are not.
    const inProject = async (userId: string) => {
      const project = await prisma.project.create({
        data: { name: `${prefix} ${userId}`, color: DEFAULT_LIST_COLOR, ownerId: owner.id, members: { create: { userId, role: 'member' } } },
      })
      return (await channelFor({ project: { connect: { id: project.id } } })).listId
    }
    expect(await whose.mustMentionHer({ listId: await inProject(member.id) })).toBe(true)
    expect(await whose.mustMentionHer({ listId: await inProject(agent.id) })).toBe(false)
  })
})

describe('where pushes are sent', () => {
  it('an Apple device registers, moves to the next person, comes back, and switches off', async () => {
    const { registerApnsToken, deactivateApnsToken } = await import('@/lib/apns-tokens')
    const token = `AB${process.pid}${Date.now()}`
    const input = { token, environment: 'sandbox' as const, platform: 'ios' as const }
    const rows = () => prisma.apnsDeviceToken.findMany({ where: { token: token.toLowerCase() }, orderBy: { createdAt: 'asc' } })

    const saved = await registerApnsToken(owner.id, { ...input, bundleId: 'cc.astrid', clearsNotifications: true })
    expect(await rows()).toEqual([saved])
    expect(saved).toMatchObject({ userId: owner.id, environment: 'sandbox', bundleId: 'cc.astrid', clearsNotifications: true, isActive: true })

    await registerApnsToken(member.id, input)
    expect((await rows()).map(row => [row.userId, row.isActive])).toEqual([[owner.id, false], [member.id, true]])

    // The same row comes back, and a build that sends no bundle id does not erase the old one.
    expect(await registerApnsToken(owner.id, input)).toMatchObject({
      id: saved.id, isActive: true, bundleId: 'cc.astrid', clearsNotifications: false,
    })
    expect((await rows()).map(row => row.isActive)).toEqual([true, false])

    expect(await deactivateApnsToken(outsider.id, token)).toEqual({ count: 0 })
    expect(await deactivateApnsToken(owner.id, token)).toEqual({ count: 1 })
    expect((await rows()).map(row => row.isActive)).toEqual([false, false])
  })

  it('an Apple device may register twice at once', async () => {
    const { registerApnsToken } = await import('@/lib/apns-tokens')
    const token = `cd${process.pid}${Date.now()}`
    const saved = await Promise.all(Array.from({ length: 6 }, () =>
      registerApnsToken(owner.id, { token, environment: 'production', platform: 'macos' })))
    expect(new Set(saved.map(row => row.id)).size).toBe(1)
  })

  it('a browser subscribes, unsubscribes only itself, and comes back to the same row', async () => {
    const v1 = await import('@/app/api/v1/users/me/push-subscriptions/route')
    const path = '/api/v1/users/me/push-subscriptions'
    const endpoint = `https://push.example.test/${prefix}`
    const subscribe = async (p256dh: string, over: object = {}) =>
      (await (await v1.POST(request(path, 'POST', { endpoint, keys: { p256dh, auth: 'a' }, ...over }))).json()).id as string
    const unsubscribe = async () =>
      (await (await v1.DELETE(request(`${path}?endpoint=${encodeURIComponent(endpoint)}`, 'DELETE'))).json()).deactivated
    const list = async () => (await (await v1.GET(request(path))).json()).subscriptions
    const row = (id: string) => prisma.pushSubscription.findUnique({ where: { id } })

    as(member)
    const theirs = await subscribe('theirs')
    as(owner)
    const id = await subscribe('first', { userAgent: 'Firefox' })
    expect(await list()).toEqual(wire(await prisma.pushSubscription.findMany({
      where: { id }, select: { id: true, endpoint: true, userAgent: true, createdAt: true, updatedAt: true },
    })))

    expect(await unsubscribe()).toBe(1)
    expect(await list()).toEqual([])
    expect(await row(theirs)).toMatchObject({ isActive: true })

    expect(await subscribe('second')).toBe(id)
    expect(await row(id)).toMatchObject({ isActive: true, p256dh: 'second', userAgent: 'Firefox' })

    // The older route finds the same row, and makes one for an endpoint it has not seen.
    const { POST } = await import('@/app/api/push/subscribe/route')
    const older = async (to: string) => (await (await POST(
      request('/api/push/subscribe', 'POST', { subscription: { endpoint: to, keys: { p256dh: 'p', auth: 'a' } } }))).json())
    await unsubscribe()
    expect(await older(endpoint)).toMatchObject({ success: true, subscriptionId: id })
    expect(await row(id)).toMatchObject({ isActive: true })
    const { subscriptionId } = await older(`${endpoint}-new`)
    expect(await row(subscriptionId)).toMatchObject({ userId: owner.id, endpoint: `${endpoint}-new`, isActive: true })
  })
})
