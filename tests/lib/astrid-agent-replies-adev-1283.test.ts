/**
 * ADEV-1283 — what Astrid says when she fails, runs out of steps, or is asked to delete.
 *
 * These run the real provider loop and the real api_request tool against a fake
 * `fetch`, because each bug was in how those two and the reply fit together.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { BRAND } from '@/lib/brand/config'
import en from '@/lib/i18n/locales/en.json'

const db = vi.hoisted(() => ({
  userFindFirst: vi.fn(), userFindUnique: vi.fn(), listFindUnique: vi.fn(),
}))
vi.mock('@/lib/prisma8', async () => (await import('@/tests/helpers/fake-prisma8')).fakePrisma8Module())
vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findFirst: db.userFindFirst, findUnique: db.userFindUnique },
    chatMessage: { findMany: vi.fn().mockResolvedValue([]) },
    task: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null) },
    taskList: { findUnique: db.listFindUnique },
    reminderSettings: { findUnique: vi.fn().mockResolvedValue(null) },
  },
}))
vi.mock('@/lib/api-key-cache', () => ({
  getAIServiceCredential: vi.fn().mockResolvedValue('key'),
  getPreferredAIService: vi.fn().mockResolvedValue('claude'),
}))
vi.mock('@/lib/sse-utils', () => ({ broadcastToUsers: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/chat-access', () => ({ getChatChannelRecipients: vi.fn().mockResolvedValue(['user-1']) }))
const typing = vi.hoisted(() => ({ startTyping: vi.fn(), stopTyping: vi.fn() }))
vi.mock('@/lib/astrid-agent/typing-indicator', () => typing)
vi.mock('@/lib/astrid-agent/user-preferences', () => ({
  loadUserAIPreferences: vi.fn().mockResolvedValue({ model: undefined, email: 'jon@example.com' }),
}))
vi.mock('@/lib/astrid-api-client', () => ({ getTokenForUser: vi.fn().mockResolvedValue('token') }))
const postCommentAs = vi.hoisted(() => vi.fn())
vi.mock('@/services/post-comment-as', () => ({ postCommentAs }))

const store = vi.hoisted(() => new Map<string, unknown>())
vi.mock('@/lib/redis', () => ({
  RedisCache: {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: unknown) => { store.set(key, value) }),
    del: vi.fn(async (key: string) => { store.delete(key) }),
  },
}))

import { processAstridComment, processAstridMessage } from '@/lib/astrid-agent-runtime'
import { duplicateError, prisma8 } from '@/tests/helpers/fake-prisma8'

const chat = (over: Record<string, unknown> = {}) => ({
  userMessage: 'delete the milk task', userId: 'user-1', userName: 'Jon', channelId: 'chan-1',
  listId: null, locale: 'en', replyClientRequestId: 'astrid-reply:m1', ...over,
})

type ToolInput = { method: string; path: string; body?: Record<string, unknown> }
const toolCall =(input: ToolInput) => ({
  stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'api_request', input }],
})
const say = (text: string) => ({ stop_reason: 'end_turn', content: text ? [{ type: 'text', text }] : [] })

let modelTurns: Array<Record<string, unknown> | { status: number; body?: string }>
let apiCalls: Array<{ method: string; path: string }>
let api: (method: string, path: string) => { status?: number; body: unknown }

beforeEach(() => {
  vi.clearAllMocks()
  store.clear()
  modelTurns = []
  apiCalls = []
  api = (_method, path) => ({ body: { task: { id: path.split('/').pop(), title: 'Buy milk' } } })
  db.userFindFirst.mockResolvedValue({ id: 'astrid-id', name: 'Astrid' })
  db.userFindUnique.mockResolvedValue({ aiAssistantSettings: null })
  db.listFindUnique.mockResolvedValue(null)
  prisma8.reset()
  prisma8.answer('TaskList.first', db.listFindUnique)
  prisma8.answer('ChatMessage.create', { id: 'r1', createdAt: new Date(0), updatedAt: new Date(0) })
  postCommentAs.mockResolvedValue({ ok: true })
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.startsWith('https://api.anthropic.com/')) {
      const turn = modelTurns.length > 1 ? modelTurns.shift()! : modelTurns[0]
      if ('status' in turn) return new Response(String(turn.body ?? ''), { status: turn.status as number })
      return Response.json(turn)
    }
    const call = { method: (init?.method ?? 'GET').toUpperCase(), path: new URL(url).pathname }
    apiCalls.push(call)
    const { status = 200, body } = api(call.method, call.path)
    return Response.json(body, { status })
  }))
})
afterEach(() => vi.unstubAllGlobals())

const posts = () => prisma8.calls('ChatMessage.create').map(call => call.args[0] as Record<string, string>)
const replies = () => posts().map(post => post.content)
const deletes = () => apiCalls.filter(call => call.method === 'DELETE')
const settingsLink = '](/settings/agents)'

describe('ADEV-1283: a failure is said, not swallowed', () => {
  it.each([
    [401, '', 'refused the key'],
    [429, '', 'usage limit'],
    [400, 'Your credit balance is too low', 'usage limit'],
    [400, 'API key not valid. Please pass a valid API key.', 'refused the key'],
    [404, 'model: not found', "didn't accept the request"],
    [529, '', "isn't responding"],
  ])('HTTP %i %s → "%s"', async (status, body, reason) => {
    modelTurns = [{ status, body }]
    await processAstridMessage(chat())
    expect(replies()).toHaveLength(1)
    expect(replies()[0]).toContain(reason)
    // Plain words: no status code, no provider text.
    expect(replies()[0]).not.toContain(String(status))
    expect(posts()[0]).toMatchObject({ authorId: 'astrid-id', clientRequestId: 'astrid-reply:m1' })
    expect(typing.stopTyping).toHaveBeenCalled()
  })

  it('links to the settings page when that is where the fix is', async () => {
    modelTurns = [{ status: 401 }]
    await processAstridMessage(chat())
    expect(replies()[0]).toContain(settingsLink)
  })

  it('says so when the model answers with nothing, instead of "Done!"', async () => {
    modelTurns = [say('')]
    await processAstridMessage(chat())
    expect(replies()).toEqual([en.astridAgent.failure.empty])
  })

  it('tells the person what was already done before the failure', async () => {
    modelTurns = [toolCall({ method: 'POST', path: '/api/v1/tasks', body: { title: 'Buy milk' } }), { status: 503 }]
    api = () => ({ body: { task: { id: 'task-1', title: 'Buy milk' } } })
    await processAstridMessage(chat())
    expect(replies()[0]).toContain("isn't responding")
    expect(replies()[0]).toContain('Created: ![Buy milk](task-1)')
  })

  it('does not post a second message when the reply was already posted by a racing run', async () => {
    modelTurns = [say('Hello')]
    prisma8.answer('ChatMessage.create', () => { throw duplicateError() })
    await processAstridMessage(chat())
    expect(posts()).toHaveLength(1)
  })

  it('answers a failed task comment on the task', async () => {
    modelTurns = [{ status: 429 }]
    await processAstridComment({
      commentContent: 'hi', userId: 'user-1', userName: 'Jon', taskId: 'task-1', taskTitle: 'Buy milk', listId: null,
    })
    expect(postCommentAs).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 'task-1', authorId: 'astrid-id', content: expect.stringContaining('usage limit'),
    }))
  })
})

describe('ADEV-1283: running out of steps is not success', () => {
  it('lists what was done and what failed, and says it stopped early', async () => {
    const add = (title: string) => toolCall({ method: 'POST', path: '/api/v1/tasks', body: { title } })
    modelTurns = [add('One'), add('Two'), add('Three')]
    let n = 0
    api = () => (++n === 2
      ? { status: 400, body: { error: 'bad' } }
      : { body: { task: { id: `task-${n}`, title: `Task ${n}` } } })
    await processAstridMessage(chat({ userMessage: 'add lots of tasks' }))

    const [reply] = replies()
    expect(reply).not.toContain('I completed the actions requested')
    expect(reply).toContain(en.astridAgent.reply.stopped)
    expect(reply).toContain('Created: ![Task 1](task-1)')
    expect(reply).toContain("Didn't work: Two")
  })

  it('says nothing changed when it only looked things up', async () => {
    modelTurns = [toolCall({ method: 'GET', path: '/api/v1/tasks' })]
    api = () => ({ body: { tasks: [] } })
    await processAstridMessage(chat())
    expect(replies()[0]).toContain(en.astridAgent.reply.stopped)
    expect(replies()[0]).toContain(en.astridAgent.reply.nothingDone)
  })
})

describe('ADEV-1283: deleting asks the person first', () => {
  const askToDelete = async (over = {}, method = 'DELETE') => {
    modelTurns = [toolCall({ method, path: '/api/v1/tasks/task-1' }), say('Deleted it!')]
    await processAstridMessage(chat(over))
  }

  it('does not delete; it names the task and asks, whatever the model claims', async () => {
    await askToDelete()
    expect(deletes()).toEqual([])
    expect(replies()[0]).toContain('![Buy milk](task-1)')
    expect(replies()[0]).toContain('**yes**')
    expect(replies()[0]).not.toContain('Deleted it!')
  })

  it('is not fooled by a lower-case method', async () => {
    await askToDelete({}, 'delete')
    expect(deletes()).toEqual([])
  })

  it('deletes after the person says yes, once', async () => {
    await askToDelete()
    await processAstridMessage(chat({ userMessage: 'Yes!' }))
    expect(deletes()).toEqual([{ method: 'DELETE', path: '/api/v1/tasks/task-1' }])
    expect(replies()[1]).toContain('Deleted: Buy milk')

    modelTurns = [say('Yes to what?')]
    await processAstridMessage(chat({ userMessage: 'yes' }))
    expect(deletes()).toHaveLength(1)
  })

  it('accepts yes in the language it asked in, and after an @mention', async () => {
    await askToDelete({ locale: 'fr', listId: 'list-1' })
    expect(replies()[0]).toContain(`**@${BRAND.agentIdentityName} oui**`)
    await processAstridMessage(chat({ locale: 'fr', userMessage: '@[Astrid](astrid-id) oui' }))
    expect(deletes()).toHaveLength(1)
  })

  // Clients take the mentions out of the question, so the words cannot say it (ADEV-1296).
  it('asks for the @mention again where she was reached by one', async () => {
    await askToDelete({ mentioned: true })
    expect(replies()[0]).toContain(`**@${BRAND.agentIdentityName} yes**`)
  })

  describe('in a list (ADEV-1561)', () => {
    const listOf = (...people: string[]) => ({
      name: 'Home', ownerId: 'user-1', privacy: 'PRIVATE', publicListType: null,
      listMembers: [
        ...people.map(userId => ({ userId, user: { isAIAgent: false } })),
        { userId: 'claude-id', user: { isAIAgent: true } },
      ],
    })

    it('a plain yes is enough where the person is alone', async () => {
      db.listFindUnique.mockResolvedValue(listOf('user-1'))
      await askToDelete({ listId: 'list-1' })
      expect(replies()[0]).toContain('**yes**')
      await processAstridMessage(chat({ listId: 'list-1', userMessage: 'yes' }))
      expect(deletes()).toHaveLength(1)
    })

    it('she has to be named in a shared one', async () => {
      db.listFindUnique.mockResolvedValue(listOf('user-1', 'ann'))
      await askToDelete({ listId: 'list-1' })
      expect(replies()[0]).toContain(`**@${BRAND.agentIdentityName} yes**`)
    })
  })

  it.each(['no', 'yes but not that one', 'what is due today?'])('anything else ("%s") cancels it', async answer => {
    await askToDelete()
    modelTurns = [say('OK')]
    await processAstridMessage(chat({ userMessage: answer }))
    await processAstridMessage(chat({ userMessage: 'yes' }))
    expect(deletes()).toEqual([])
  })

  it("does not take someone else's yes, or a yes in another channel", async () => {
    await askToDelete()
    modelTurns = [say('OK')]
    await processAstridMessage(chat({ userId: 'user-2', userMessage: 'yes' }))
    await processAstridMessage(chat({ channelId: 'chan-2', userMessage: 'yes' }))
    expect(deletes()).toEqual([])
  })

  it('reports a delete that the server refused as not done', async () => {
    await askToDelete()
    api = () => ({ status: 403, body: { error: 'Forbidden' } })
    await processAstridMessage(chat({ userMessage: 'yes' }))
    expect(replies()[1]).toContain("Didn't work: ![Buy milk](task-1)")
    expect(replies()[1]).not.toContain('Deleted:')
  })

  it.each([
    { method: 'POST', path: '/api/v1/users/me/delete' },
    { method: 'POST', path: '/api/v1/tasks/../users/me/delete' },
    { method: 'DELETE', path: '/api/v1/contacts' },
    { method: 'GET', path: '/api/v1/../../admin' },
  ])('never sends $method $path', async input => {
    modelTurns = [toolCall(input), say('No')]
    await processAstridMessage(chat())
    expect(apiCalls).toEqual([])
  })

  it('asks on a task comment too, and the yes there deletes', async () => {
    const comment = { userId: 'user-1', userName: 'Jon', taskId: 'task-9', taskTitle: 'Plan', listId: null }
    modelTurns = [toolCall({ method: 'DELETE', path: '/api/v1/tasks/task-1' }), say('Deleted')]
    await processAstridComment({ ...comment, commentContent: '@[Astrid](astrid-id) delete milk' })
    expect(deletes()).toEqual([])
    await processAstridComment({ ...comment, commentContent: '@[Astrid](astrid-id) yes' })
    expect(deletes()).toHaveLength(1)
  })
})
