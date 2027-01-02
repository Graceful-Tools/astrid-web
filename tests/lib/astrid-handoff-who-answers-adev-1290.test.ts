/**
 * ADEV-1290: who answers once a client has asked for Astrid's reply.
 *
 * Settings → Agents saves the model that powers Astrid as `defaultAgentId`, for
 * example the Claude agent. The handoff read that as "Claude is an outside
 * agent" and sent it an event nothing listens to, so the person got silence.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const { BRAND } = await vi.hoisted(async () => await import('@/lib/brand/config'))

vi.mock('@/lib/chat-access', () => ({ canAccessChatChannel: vi.fn(async () => true) }))

const resolveDefaultAgentWithReason = vi.hoisted(() => vi.fn())
vi.mock('@/lib/resolve-default-agent', () => ({ resolveDefaultAgentWithReason }))

const postAstridModelSetupPrompt = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('@/lib/astrid-agent/model-setup-prompt', () => ({ postAstridModelSetupPrompt }))

const enqueueJob = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => 'queued'))
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob }))

const broadcastToUsers = vi.hoisted(() => vi.fn())
vi.mock('@/lib/sse-utils', () => ({ broadcastToUsers }))

vi.mock('@/lib/astrid-agent', () => ({ ASTRID_EMAIL: `astrid@${BRAND.agentEmailDomain}` }))
vi.mock('@/lib/redis', () => ({ RedisCache: { get: vi.fn(async () => null), set: vi.fn() } }))

const getAgentExecutionMode = vi.hoisted(() => vi.fn())
vi.mock('@/lib/ai/agent-execution-mode', () => ({ getAgentExecutionMode }))

const users: Record<string, { email: string; name: string }> = {
  'user-1': { email: 'me@example.test', name: 'Me' },
  'agent-astrid': { email: `astrid@${BRAND.agentEmailDomain}`, name: 'Astrid' },
  'agent-openai': { email: `openai@${BRAND.agentEmailDomain}`, name: 'OpenAI' },
}
const stored = vi.hoisted(() => ({ content: '', previous: null as unknown, listId: 'list-1' as string | null }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    chatMessage: {
      findUnique: vi.fn(async () => ({ channelId: 'channel-1', content: stored.content, createdAt: new Date(0) })),
    },
    chatChannel: { findUnique: vi.fn(async () => ({ listId: stored.listId })) },
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => users[where.id] ?? null),
      findMany: vi.fn(async ({ where }: { where: { email: string; id: { in: string[] } } }) =>
        where.id.in.filter(id => users[id]?.email === where.email).map(id => ({ id }))),
    },
  },
}))

import { handOffAstridReply } from '@/lib/astrid-handoff'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

const ask = (content: string) => {
  stored.content = content
  return handOffAstridReply({ channelId: 'channel-1', userId: 'user-1', messageId: 'msg-1', content })
}

beforeEach(() => {
  vi.clearAllMocks()
  getAgentExecutionMode.mockResolvedValue('api')
  stored.previous = null
  prisma8.reset()
  prisma8.answer('ChatMessage.first', () => stored.previous)
  prisma8.answer('TaskList.first', null)
  stored.listId = 'list-1'
})

describe('ADEV-1561: the answer to her own question goes to Astrid', () => {
  const said = (content: string, aiAgentType: string) => ({ content, clientRequestId: null, author: { isAIAgent: true, aiAgentType } })
  const outsideDefault = () => {
    resolveDefaultAgentWithReason.mockResolvedValue({ agentId: 'agent-openai' })
    getAgentExecutionMode.mockResolvedValue('polling')
  }

  it.each([['in a list', 'list-1'], ['in My Tasks', null]])('%s, when an outside agent is the default', async (_name, listId) => {
    outsideDefault()
    stored.listId = listId
    stored.previous = said('Want me to add Plank?', 'astrid_agent')

    expect(await ask('Yes')).toEqual({ ok: true, dispatched: 'astrid' })
    // A bare "yes" that answers no question would go to the default, so she has to be named.
    expect(enqueueJob).toHaveBeenCalledWith('astrid-handoff', expect.objectContaining({ mentioned: true }), expect.anything())
    expect(broadcastToUsers).not.toHaveBeenCalled()
  })

  it('when nobody is the default', async () => {
    resolveDefaultAgentWithReason.mockResolvedValue({ agentId: null, reason: 'none' })
    stored.previous = said('Want me to add Plank?', 'astrid_agent')
    expect(await ask('Yes')).toEqual({ ok: true, dispatched: 'astrid' })
  })

  it.each([
    ['a statement of hers', said('Done.', 'astrid_agent')],
    ["another agent's question", said('Ship it?', 'openai_agent')],
    ['nothing', null],
  ])('but a message after %s follows the default', async (_name, previous) => {
    outsideDefault()
    stored.previous = previous
    expect(await ask('Yes')).toEqual({ ok: true, dispatched: 'external-agent' })
  })

  it('and she need not be named again where she is the default, though she was', async () => {
    resolveDefaultAgentWithReason.mockResolvedValue({ agentId: 'agent-astrid' })
    await ask('@[Astrid](agent-astrid) delete milk')
    expect(enqueueJob).toHaveBeenCalledWith('astrid-handoff', expect.objectContaining({ mentioned: false }), expect.anything())
  })
})

describe('ADEV-1290: Astrid answers with the model that powers her', () => {
  it('runs on the chosen provider when Astrid runs it', async () => {
    resolveDefaultAgentWithReason.mockResolvedValue({ agentId: 'agent-openai' })

    expect(await ask('hello')).toEqual({ ok: true, dispatched: 'astrid' })
    expect(enqueueJob).toHaveBeenCalledWith(
      'astrid-handoff',
      expect.objectContaining({ userMessage: 'hello', service: 'openai' }),
      { dedupeKey: 'astrid-handoff:msg-1' },
    )
    expect(broadcastToUsers).not.toHaveBeenCalled()
  })

  it('calls no provider when the chosen agent runs on the person’s own computer', async () => {
    resolveDefaultAgentWithReason.mockResolvedValue({ agentId: 'agent-openai' })
    getAgentExecutionMode.mockResolvedValue('polling')

    expect(await ask('hello')).toEqual({ ok: true, dispatched: 'external-agent' })
    expect(enqueueJob).not.toHaveBeenCalled()
  })

  it('answers an @Astrid mention on the chosen provider too', async () => {
    resolveDefaultAgentWithReason.mockResolvedValue({ agentId: 'agent-openai' })

    expect(await ask('@[Astrid](agent-astrid) hello')).toEqual({ ok: true, dispatched: 'astrid' })
    expect(enqueueJob).toHaveBeenCalledWith(
      'astrid-handoff', expect.objectContaining({ service: 'openai' }), expect.anything(),
    )
  })

  it('reads the mention from the saved message, not from the question (ADEV-1296)', async () => {
    resolveDefaultAgentWithReason.mockResolvedValue({ agentId: null, reason: 'none' })
    stored.content = '@[Astrid](agent-astrid) hello'

    expect(await handOffAstridReply({ channelId: 'channel-1', userId: 'user-1', messageId: 'msg-1', content: 'hello' }))
      .toEqual({ ok: true, dispatched: 'astrid' })
    expect(enqueueJob).toHaveBeenCalledWith(
      'astrid-handoff', expect.objectContaining({ userMessage: 'hello', mentioned: true }), expect.anything(),
    )
  })

  it('stays quiet when no assistant is chosen and Astrid is not mentioned', async () => {
    resolveDefaultAgentWithReason.mockResolvedValue({ agentId: null, reason: 'none' })

    expect(await ask('@[Me](user-1) note')).toMatchObject({ dispatched: 'none', reason: 'no-agent' })
    expect(enqueueJob).not.toHaveBeenCalled()
  })
})
