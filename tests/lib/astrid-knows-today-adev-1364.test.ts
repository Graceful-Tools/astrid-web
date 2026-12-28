/**
 * ADEV-1364: the Astrid the server runs, asked what matters most today. She was told neither the
 * date nor the time zone, and `GET /api/v1/lists` came back to her whole.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const loadMyOpenTasks = vi.hoisted(() => vi.fn())
vi.mock('@/lib/tasks/my-open-tasks', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/tasks/my-open-tasks')>()),
  loadMyOpenTasks,
}))
const posted = vi.hoisted(() => vi.fn())
vi.mock('@/lib/astrid-agent/post-chat-reply', () => ({ postChatReply: posted }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: {
      findFirst: vi.fn().mockResolvedValue({ id: 'astrid-id', name: 'Astrid' }),
      findUnique: vi.fn().mockResolvedValue({ aiAssistantSettings: null }),
    },
    chatMessage: { findMany: vi.fn().mockResolvedValue([]) },
    reminderSettings: { findUnique: vi.fn().mockResolvedValue({ dailyDigestTimezone: 'UTC' }) },
  },
}))
vi.mock('@/lib/api-key-cache', () => ({
  getAIServiceCredential: async () => 'key', getPreferredAIService: async () => 'claude',
}))
vi.mock('@/lib/chat-access', () => ({ getChatChannelRecipients: async () => ['user-1'] }))
vi.mock('@/lib/astrid-agent/typing-indicator', () => ({ startTyping: vi.fn(), stopTyping: vi.fn() }))
vi.mock('@/lib/astrid-agent/user-preferences', () => ({
  loadUserAIPreferences: async () => ({ model: undefined, email: 'jon@example.com' }),
}))
vi.mock('@/lib/astrid-api-client', () => ({ getTokenForUser: async () => 'token' }))
vi.mock('@/lib/redis', () => ({ RedisCache: { get: async () => null, set: async () => {}, del: async () => {} } }))

import { processAstridMessage } from '@/lib/astrid-agent-runtime'

const LISTS = Array.from({ length: 400 }, (_, i) => ({ id: `l${i}`, name: `List ${i}`, description: 'd'.repeat(2000) }))
let asked: Array<{ system: string; messages: Array<{ content: unknown }> }>
let apiUrls: string[]
let turns: object[]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  // Tuesday in UTC, still Monday in Los Angeles.
  vi.setSystemTime(new Date('2026-12-29T03:00:00Z'))
  posted.mockReset().mockResolvedValue(undefined)
  asked = []
  apiUrls = []
  loadMyOpenTasks.mockResolvedValue({
    today: '2026-12-28', timeZone: 'America/Los_Angeles',
    overdueOrDueToday: { total: 20, tasks: [{ id: 't1', title: 'Pay rent', priority: 3, due: '2026-12-27', overdue: true, lists: ['Home'], about: 'To Sam', needsYou: 'agent_question', blocksOthers: 2 }] },
    laterOrNoDate: { total: 0, tasks: [] },
  })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (String(url).startsWith('https://api.anthropic.com/')) {
      asked.push(JSON.parse(String(init.body)))
      return Response.json(turns.shift())
    }
    apiUrls.push(String(url))
    return Response.json(String(url).includes('/lists') ? { lists: LISTS } : { tasks: [] })
  }))
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const ask = (timeZone?: string) => processAstridMessage({
  userMessage: 'What are my three most important tasks today?', userId: 'user-1', userName: 'Jon',
  channelId: 'chan-1', listId: null, replyClientRequestId: 'r1', timeZone,
})
const use = (path: string, query?: object) =>
  ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'api_request', input: { method: 'GET', path, query } }] })
const say = { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Pay rent.' }] }
const toolResult = () => JSON.stringify(asked[1].messages.at(-1)!.content)

describe('hosted Astrid, asked about today (ADEV-1364)', () => {
  it("is told the person's own day and their tasks across all lists", async () => {
    turns = [say]
    await ask('America/Los_Angeles')
    const [{ system }] = asked
    expect(system).toContain('Today: Monday, December 28, 2026 (time zone America/Los_Angeles)')
    expect(system).toContain('Overdue or due today (20, the first 1 shown):\n- [t1] Pay rent [P3] (due: 2026-12-27) OVERDUE in Home; needs the person (agent_question); blocks 2 open; about: To Sam')
    expect(system).toContain('give a short reason for each task you name')
    expect(system).toContain('/api/v1/users/me/open-tasks?timeZone=America/Los_Angeles')
    expect(system).toContain('never ask them for one')
    expect(posted).toHaveBeenCalledWith(expect.objectContaining({ content: 'Pay rent.' }))
  })

  it('reads UTC when nobody knows better', async () => {
    turns = [say]
    await ask()
    expect(asked[0].system).toContain('Today: Tuesday, December 29, 2026 (time zone UTC)')
  })

  it('gets 400 lists as names, and can search them', async () => {
    turns = [use('/api/v1/lists'), say]
    await ask()
    expect(toolResult().length).toBeLessThan(10_000)
    expect(toolResult()).toContain('List 99')

    asked = []
    turns = [use('/api/v1/lists', { search: 'list 399' }), say]
    await ask()
    expect(toolResult()).toContain('List 399')
    expect(toolResult()).not.toContain('List 12')
  })

  it('reads tasks without their descriptions', async () => {
    turns = [use('/api/v1/tasks', { completed: 'false' }), say]
    await ask()
    expect(new URL(apiUrls[0]).searchParams.get('omit')).toBe('description,listMembers')
  })
})
