/**
 * ADEV-1283 — a message to an agent is answered by a reply to it, not by any later post.
 *
 * An automatic deploy report signed Claude used to mark every earlier message
 * from a person as answered. Against real rows since the query moved to Prisma 8
 * (ADEV-1726): the rules are all in its `where`.
 */
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

const service = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('@/lib/messages-service-setting', () => ({ messagesServiceBindingId: () => service.id }))

type Person = 'jon' | 'claude' | 'copilot' | 'astrid'
interface Row { id: string; by: Person; content: string; at: Date; replyTo?: string; waitsFor?: 'computer' | 'service' }

const prefix = runPrefix('agentchat')
let prisma: PrismaClient
let chat: typeof import('@/lib/agent-queue-chat')
let ids: Record<Person, string>
let question: Row
let list: { id: string; channelId: string }

beforeAll(async () => {
  prisma = await connectAppPrisma()
  chat = await import('@/lib/agent-queue-chat')
  const create = async (name: Person) => (await prisma.user.create({
    data: buildUserCreate({ email: `${prefix}-${name}@example.test`, name, isAIAgent: name !== 'jon' }),
  })).id
  ids = { jon: await create('jon'), claude: await create('claude'), copilot: await create('copilot'), astrid: await create('astrid') }
  question = { id: 'q', by: 'jon', content: 'did it ship?', at: after(1) }
}, 60_000)

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

beforeEach(async () => {
  service.id = null
  const { id } = await prisma.taskList.create({ data: buildListCreate(ids.jon) })
  list = { id, channelId: (await prisma.chatChannel.create({ data: { listId: id } })).id }
})

const after = (minutes: number) => new Date(chat.REPLY_RULE_SINCE.getTime() + minutes * 60_000)
const before = (minutes: number) => after(-minutes)
/** Row names are short in a test and unique in the table. */
const rowId = (name: string) => `${list.channelId}:${name}`

async function say(...rows: Row[]) {
  for (const { id, by, content, at, replyTo, waitsFor } of rows) {
    await prisma.chatMessage.create({
      data: {
        id: rowId(id), channelId: list.channelId, authorId: ids[by], content, createdAt: at,
        ...(replyTo ? { replyToId: rowId(replyTo) } : {}),
      },
    })
    if (waitsFor) {
      await prisma.chatComputerRequest.create({
        data: { messageId: rowId(id), channelId: list.channelId, userId: ids[by], agentId: ids.astrid, forService: waitsFor === 'service' },
      })
    }
  }
}

const inbox = (mailbox: Exclude<Person, 'jon'> = 'claude') =>
  chat.unansweredChatMessages({ agentId: ids[mailbox], mailbox, listId: list.id, includeChat: true, skipped: [] })
const waiting = async (mailbox?: Exclude<Person, 'jon'>) =>
  (await inbox(mailbox)).map(message => message.id.slice(list.channelId.length + 1))

describe("a message the sender's own computer answers (ADEV-1285)", () => {
  it("leaves Claude's queue, so it is not answered twice, and stays in another agent's", async () => {
    await say({ ...question, waitsFor: 'computer' }, { ...question, id: 'q2', at: after(2) })
    expect(await waiting()).toEqual(['q2'])
    expect(await waiting('copilot')).toEqual(['q', 'q2'])
  })
})

describe('a message the approved service answers (ADEV-1377)', () => {
  it("leaves the assistant's queue only: the service answers for nobody else", async () => {
    await say({ ...question, waitsFor: 'service' })
    expect(await waiting('astrid')).toEqual([])
    expect(await waiting('claude')).toEqual(['q'])
  })

  it("keeps even an unrecorded message out of the assistant's queue while a service is set", async () => {
    await say(question)
    expect(await waiting('astrid')).toEqual(['q'])
    service.id = 'binding-1'
    expect(await waiting('astrid')).toEqual([])
    expect(await waiting('claude')).toEqual(['q'])
  })
})

describe('isMessageInChannel (ADEV-1283)', () => {
  it('accepts only a message of that channel, so a reply cannot answer one elsewhere', async () => {
    const { isMessageInChannel } = await import('@/lib/chat-access')
    await say(question)
    expect(await isMessageInChannel(rowId('q'), list.channelId)).toBe(true)
    expect(await isMessageInChannel(rowId('q'), 'another-channel')).toBe(false)
    expect(await isMessageInChannel('missing', list.channelId)).toBe(false)
    expect(await isMessageInChannel({ not: rowId('q') }, list.channelId)).toBe(false)
  })
})

describe('unanswered chat messages (ADEV-1283)', () => {
  it('say who wrote what, where and when', async () => {
    await say(question)
    expect(await inbox()).toEqual([{
      id: rowId('q'), channelId: list.channelId, authorId: ids.jon, authorName: 'jon',
      content: 'did it ship?', createdAt: after(1).toISOString(),
    }])
  })

  it('are none for a list with no channel yet, and never another list’s', async () => {
    await say(question)
    const other = await prisma.taskList.create({ data: buildListCreate(ids.jon) })
    const ask = () => chat.unansweredChatMessages({ agentId: ids.claude, mailbox: 'claude', listId: other.id, includeChat: true, skipped: [] })
    expect(await ask()).toEqual([])
    await prisma.chatChannel.create({ data: { listId: other.id } })
    expect(await ask()).toEqual([])
  })

  it('a message survives a later automatic post by the same agent', async () => {
    await say(question, { id: 'report', by: 'claude', content: 'Deployed', at: after(5) })
    expect(await waiting()).toEqual(['q'])
  })

  it('a reply to it answers it, and only it', async () => {
    await say(question, { ...question, id: 'q2', at: after(2) }, { id: 'a', by: 'claude', content: 'Yes', at: after(5), replyTo: 'q' })
    expect(await waiting()).toEqual(['q2'])
  })

  it("another agent's reply does not answer for this one", async () => {
    await say(question, { id: 'a', by: 'copilot', content: 'Yes', at: after(5), replyTo: 'q' })
    expect(await waiting()).toEqual(['q'])
  })

  it("another agent's post waits only when it names this agent", async () => {
    await say(
      { id: 'summary', by: 'copilot', content: 'Pushed two fixes', at: after(1) },
      { id: 'ask', by: 'copilot', content: `@[Claude](${ids.claude}) can you check?`, at: after(2) },
      { id: 'other', by: 'copilot', content: `@[Astrid](${ids.astrid}) can you check?`, at: after(3) },
    )
    expect(await waiting()).toEqual(['ask'])
  })

  it('messages from before the rule keep the old one, so old chat does not come back', async () => {
    await say(
      { ...question, id: 'old-answered', at: before(60) },
      { id: 'post', by: 'claude', content: 'Deployed', at: before(50) },
      { ...question, id: 'old-waiting', at: before(40) },
    )
    expect(await waiting()).toEqual(['old-waiting'])
  })
})
