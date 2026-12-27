/**
 * ADEV-1283 — web asks Astrid to reply.
 *
 * iOS and Mac call `astrid-response` for an @Astrid mention or any message in a
 * personal channel. Web only posted the message, so nobody ever answered.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { agentEmail } from '@/lib/brand/agent-emails'
import { useChatChannel } from '@/hooks/use-chat-channel'

const ASTRID = { id: 'astrid-id', email: agentEmail('astrid') }
const CLAUDE = { id: 'claude-id', email: agentEmail('claude') }
const members = [ASTRID, CLAUDE]

let responseStatus: number
let calls: Array<{ url: string; body: Record<string, unknown> }>

beforeEach(() => {
  responseStatus = 202
  calls = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({ messages: [], hasMore: false, nextCursor: null })
    const body = JSON.parse(String(init.body))
    calls.push({ url, body })
    if (url.endsWith('/astrid-response')) return Response.json({}, { status: responseStatus })
    return Response.json({ message: { id: 'msg-1', channelId: 'chan-1', content: body.content, clientRequestId: body.clientRequestId } }, { status: 201 })
  }))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function send(content: string, listId: string | null | undefined, onReplyNotRequested = vi.fn()) {
  const { result } = renderHook(() => useChatChannel({
    channelId: 'chan-1', currentUserId: 'user-1', listId, members, onReplyNotRequested,
  }))
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  await act(() => result.current.sendMessage(content))
  return { result, onReplyNotRequested }
}
const asked = () => calls.filter(call => call.url.endsWith('/astrid-response'))

describe('useChatChannel asks Astrid (ADEV-1283)', () => {
  it('for an @Astrid mention in a list, naming the saved message', async () => {
    await send('@[Astrid](astrid-id) what is due?', 'list-1')
    expect(asked()).toEqual([{
      url: '/api/v1/chat/channels/chan-1/astrid-response',
      body: { message_id: 'msg-1', content: '@[Astrid](astrid-id) what is due?' },
    }])
  })

  it('for any message in a personal channel', async () => {
    await send('what is due?', null)
    expect(asked()).toHaveLength(1)
  })

  it.each([
    ['a plain list message', 'hello all'],
    ['a mention of another agent', '@[Claude](claude-id) hello'],
  ])('not for %s', async (_name, content) => {
    await send(content, 'list-1')
    expect(calls).toHaveLength(1)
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
})
