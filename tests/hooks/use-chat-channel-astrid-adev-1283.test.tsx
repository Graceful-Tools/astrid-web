/**
 * ADEV-1283 — web asks Astrid to reply.
 *
 * iOS and Mac call `astrid-response` for an @Astrid mention or any message in a
 * personal channel. Web only posted the message, so nobody ever answered.
 * Which messages are hers is astrid-core's `astridReply` rule (ADEV-1296).
 */

import path from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useChatChannel } from '@/hooks/use-chat-channel'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import type { TaskList } from '@/types/task'

const core = loadCoreRulesFrom(path.join(process.cwd(), 'packages', 'astrid-rules'))

let responseStatus: number
let calls: Array<{ url: string; body: Record<string, unknown> }>
let history: unknown[]

beforeEach(() => {
  history = []
  resetBrowserCoreRulesForTests({ runJson: request => core.runJson(request), answers: () => true })
  responseStatus = 202
  calls = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({ messages: history, hasMore: false, nextCursor: null })
    const body = JSON.parse(String(init.body))
    calls.push({ url, body })
    if (url.endsWith('/astrid-response')) return Response.json({}, { status: responseStatus })
    return Response.json({ message: { id: 'msg-1', channelId: 'chan-1', content: body.content, clientRequestId: body.clientRequestId } }, { status: 201 })
  }))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  resetBrowserCoreRulesForTests()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function send(content: string, listId: string | null | undefined, onReplyNotRequested = vi.fn(), list?: TaskList) {
  const { result } = renderHook(() => useChatChannel({
    channelId: 'chan-1', currentUserId: 'user-1', listId, list, onReplyNotRequested,
  }))
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  await act(() => result.current.sendMessage(content))
  return { result, onReplyNotRequested }
}
const asked = () => calls.filter(call => call.url.endsWith('/astrid-response'))

describe('useChatChannel asks Astrid without a mention (ADEV-1561)', () => {
  const listOf = (listMembers?: Array<{ userId: string; user?: { isAIAgent: boolean } }>, over = {}) =>
    ({ id: 'list-1', ownerId: 'user-1', privacy: 'PRIVATE', listMembers, ...over }) as unknown as TaskList
  const alone = listOf([{ userId: 'user-1' }, { userId: 'claude-id', user: { isAIAgent: true } }])
  const shared = listOf([{ userId: 'user-1' }, { userId: 'ann', user: { isAIAgent: false } }])
  const herQuestion = {
    id: 'q1', channelId: 'chan-1', content: 'Want me to add Plank?', clientRequestId: 'astrid-reply:m0',
    author: { id: 'astrid-id', isAIAgent: true, aiAgentType: 'astrid_agent' },
  }
  const prompts = () => asked().map(call => call.body.content)

  it('in a list of one, agents aside', async () => {
    await send('what is due?', 'list-1', vi.fn(), alone)
    expect(prompts()).toEqual(['what is due?'])
  })

  it.each([
    ['a shared list', shared],
    ['a public list anyone may write in', listOf([], { privacy: 'PUBLIC', publicListType: 'collaborative' })],
    ['a list whose members are not loaded', listOf()],
    ['a list that is not loaded', undefined],
  ])('not in %s', async (_name, list) => {
    await send('hello all', 'list-1', vi.fn(), list)
    expect(asked()).toEqual([])
  })

  it('in a shared list, for the answer to her question and not for what follows it', async () => {
    history = [herQuestion]
    const { result } = await send('Yes', 'list-1', vi.fn(), shared)
    expect(prompts()).toEqual(['Yes'])
    await act(() => result.current.sendMessage('hello all'))
    expect(prompts()).toEqual(['Yes'])
  })

  it('sees a question that arrived while the conversation was open', async () => {
    const { result } = await send('hello all', 'list-1', vi.fn(), shared)
    act(() => {
      window.dispatchEvent(new CustomEvent('chat_message_created', { detail: { channelId: 'chan-1', message: herQuestion } }))
    })
    await act(() => result.current.sendMessage('Yes'))
    expect(prompts()).toEqual(['Yes'])
  })
})

describe('useChatChannel asks Astrid (ADEV-1283)', () => {
  it('for an @Astrid mention in a list: names the saved message, asks without the mention', async () => {
    await send('@[Astrid](astrid-id) what is due?', 'list-1')
    expect(asked()).toEqual([{
      url: '/api/v1/chat/channels/chan-1/astrid-response',
      body: { message_id: 'msg-1', content: 'what is due?' },
    }])
    // The message itself is sent as typed.
    expect(calls[0].body.content).toBe('@[Astrid](astrid-id) what is due?')
  })

  it.each(['what is due?', '@[Claude](claude-id) what is due?'])('for any message in a personal channel: %s', async content => {
    await send(content, null)
    expect(asked().map(call => call.body.content)).toEqual(['what is due?'])
  })

  it.each([
    ['a plain list message', 'hello all'],
    ['a mention of another agent', '@[Claude](claude-id) hello'],
    ['a mention with nothing to answer', '@[Astrid](astrid-id)'],
  ])('not for %s', async (_name, content) => {
    const { onReplyNotRequested } = await send(content, 'list-1')
    expect(calls).toHaveLength(1)
    expect(onReplyNotRequested).not.toHaveBeenCalled()
  })

  it('not while the channel kind is unknown', async () => {
    await send('hello', undefined)
    expect(asked()).toEqual([])
  })

  it('keeps the sent message and reports it when the request fails', async () => {
    responseStatus = 500
    const { result, onReplyNotRequested } = await send('what is due?', null)
    await waitFor(() => expect(onReplyNotRequested).toHaveBeenCalledTimes(1))
    expect(result.current.messages.map(m => m.id)).toEqual(['msg-1'])
  })

  it('reports it, rather than staying silent, when the core cannot say whose it is (ADEV-1296)', async () => {
    resetBrowserCoreRulesForTests()
    const { result, onReplyNotRequested } = await send('what is due?', null)
    expect(onReplyNotRequested).toHaveBeenCalledTimes(1)
    expect(asked()).toEqual([])
    expect(result.current.messages.map(m => m.id)).toEqual(['msg-1'])
  })
})
