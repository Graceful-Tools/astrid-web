/**
 * ADEV-1283 — a message to an agent is answered by a reply to it, not by any later post.
 *
 * An automatic deploy report signed Claude used to mark every earlier message
 * from a person as answered. Runs against a small in-memory table that applies
 * the query's own `where`, so the assertion is on who is left waiting.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockPrisma } from '@/tests/setup'
import { isMessageInChannel } from '@/lib/chat-access'
import { REPLY_RULE_SINCE, unansweredChatMessages } from '@/lib/agent-queue-chat'

const service = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('@/lib/messages-service-setting', () => ({ messagesServiceBindingId: () => service.id }))

interface Row { id: string; authorId: string; content: string; createdAt: Date; replyToId?: string; ownComputer?: boolean; forService?: boolean }

const AGENTS = ['agent-claude', 'agent-copilot']
const after = (minutes: number) => new Date(REPLY_RULE_SINCE.getTime() + minutes * 60_000)
const before = (minutes: number) => after(-minutes)

let rows: Row[]

/** Just the operators this query uses; an unknown one throws rather than matching everything. */
function matches(row: Row, where: Record<string, any>): boolean {
  return Object.entries(where).every(([key, test]) => {
    switch (key) {
      case 'channelId': return true
      case 'authorId': return typeof test === 'string' ? row.authorId === test : row.authorId !== test.not
      case 'author': return AGENTS.includes(row.authorId) === test.isAIAgent
      case 'content': return row.content.includes(test.contains)
      case 'createdAt': return test.gt ? row.createdAt > test.gt : row.createdAt >= test.gte
      case 'replies': return !rows.some(r => r.replyToId === row.id && matches(r, test.none))
      case 'OR': return test.some((t: Record<string, any>) => matches(row, t))
      case 'computerRequest': return test === null ? !row.ownComputer && !row.forService : test.forService && !!row.forService
      case 'AND': return test.every((t: Record<string, any>) => matches(row, t))
      default: throw new Error(`unsupported where: ${key}`)
    }
  })
}

beforeEach(() => {
  rows = []
  service.id = null
  const query = ({ where }: { where: Record<string, any> }) => rows
    .filter(row => matches(row, where))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
  mockPrisma.chatChannel.findUnique.mockResolvedValue({ id: 'chan-1' })
  mockPrisma.chatMessage.findFirst.mockImplementation(async (args: any) => query(args)[0] ?? null)
  mockPrisma.chatMessage.findMany.mockImplementation(async (args: any) => query(args))
})

const waiting = async (mailbox = 'claude') =>
  (await unansweredChatMessages({ agentId: `agent-${mailbox}`, mailbox, listId: 'list-1', includeChat: true, skipped: [] })).map(m => m.id)

const question: Row = { id: 'q', authorId: 'jon', content: 'did it ship?', createdAt: after(1) }

describe("a message the sender's own computer answers (ADEV-1285)", () => {
  it("leaves Claude's queue, so it is not answered twice, and stays in another agent's", async () => {
    rows = [{ ...question, ownComputer: true }, { ...question, id: 'q2' }]
    expect(await waiting()).toEqual(['q2'])
    expect(await waiting('copilot')).toEqual(['q2', 'q'])
  })
})

describe('a message the approved service answers (ADEV-1377)', () => {
  it("leaves the assistant's queue only: the service answers for nobody else", async () => {
    rows = [{ ...question, forService: true }]
    expect(await waiting('astrid')).toEqual([])
    expect(await waiting('claude')).toEqual(['q'])
  })

  it("keeps even an unrecorded message out of the assistant's queue while a service is set", async () => {
    rows = [question]
    expect(await waiting('astrid')).toEqual(['q'])
    service.id = 'binding-1'
    expect(await waiting('astrid')).toEqual([])
    expect(await waiting('claude')).toEqual(['q'])
  })
})

describe('isMessageInChannel (ADEV-1283)', () => {
  it('accepts only a message of that channel, so a reply cannot answer one elsewhere', async () => {
    mockPrisma.chatMessage.findUnique.mockImplementation(async ({ where }: any) =>
      where.id === 'q' ? { channelId: 'chan-1' } : null)
    expect(await isMessageInChannel('q', 'chan-1')).toBe(true)
    expect(await isMessageInChannel('q', 'chan-2')).toBe(false)
    expect(await isMessageInChannel('missing', 'chan-1')).toBe(false)
    expect(await isMessageInChannel({ not: 'q' }, 'chan-1')).toBe(false)
  })
})

describe('unanswered chat messages (ADEV-1283)', () => {
  it('a message survives a later automatic post by the same agent', async () => {
    rows = [question, { id: 'report', authorId: 'agent-claude', content: 'Deployed', createdAt: after(5) }]
    expect(await waiting()).toEqual(['q'])
  })

  it('a reply to it answers it, and only it', async () => {
    rows = [
      question,
      { ...question, id: 'q2', createdAt: after(2) },
      { id: 'a', authorId: 'agent-claude', content: 'Yes', createdAt: after(5), replyToId: 'q' },
    ]
    expect(await waiting()).toEqual(['q2'])
  })

  it("another agent's reply does not answer for this one", async () => {
    rows = [question, { id: 'a', authorId: 'agent-copilot', content: 'Yes', createdAt: after(5), replyToId: 'q' }]
    expect(await waiting()).toEqual(['q'])
  })

  it("another agent's post waits only when it names this agent", async () => {
    rows = [
      { id: 'summary', authorId: 'agent-copilot', content: 'Pushed two fixes', createdAt: after(1) },
      { id: 'ask', authorId: 'agent-copilot', content: '@[Claude](agent-claude) can you check?', createdAt: after(2) },
    ]
    expect(await waiting()).toEqual(['ask'])
  })

  it('messages from before the rule keep the old one, so old chat does not come back', async () => {
    rows = [
      { ...question, id: 'old-answered', createdAt: before(60) },
      { id: 'post', authorId: 'agent-claude', content: 'Deployed', createdAt: before(50) },
      { ...question, id: 'old-waiting', createdAt: before(40) },
    ]
    expect(await waiting()).toEqual(['old-waiting'])
  })
})
