/**
 * ADEV-1284: Astrid's dots show as soon as a message for her is sent, before the
 * server answers, and go when nothing accepts it.
 */

import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useAgentTyping } from '@/hooks/use-agent-typing'
import { useChatChannel } from '@/hooks/use-chat-channel'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'

// Which messages are hers is astrid-core's rule (ADEV-1296).
const core = loadCoreRulesFrom(path.join(process.cwd(), 'packages', 'astrid-rules'))

type Answer = (response: Response) => void
let answers: { message: Answer; reply: Answer }

beforeEach(() => {
  resetBrowserCoreRulesForTests({ runJson: request => core.runJson(request), answers: () => true })
  answers = {} as typeof answers
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Promise.resolve(Response.json({ messages: [], hasMore: false, nextCursor: null }))
    return new Promise<Response>(resolve => {
      answers[url.endsWith('/astrid-response') ? 'reply' : 'message'] = resolve
    })
  }))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  resetBrowserCoreRulesForTests()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function conversation(listId: string | null, content = 'What is due?') {
  const { result, rerender } = renderHook(
    ({ channelId }) => ({
      chat: useChatChannel({ channelId, currentUserId: 'me', listId }),
      typing: useAgentTyping(channelId),
    }),
    { initialProps: { channelId: 'c1' } },
  )
  await waitFor(() => expect(result.current.chat.isLoading).toBe(false))
  let sent: Promise<unknown> = Promise.resolve()
  act(() => { sent = result.current.chat.sendMessage(content).catch(() => {}) })
  return { typing: () => result.current.typing, rerender, sent }
}
const saved = () => Response.json({ message: { id: 'm1', channelId: 'c1', content: 'What is due?' } }, { status: 201 })

describe("Astrid's dots on send (ADEV-1284)", () => {
  it('show before the server has answered, and stay while she works', async () => {
    const { typing, sent } = await conversation(null)
    expect(typing()).toMatchObject({ isTyping: true, agentName: 'Astrid' })
    await act(async () => { answers.message(saved()); await sent })
    await act(async () => answers.reply(Response.json({ dispatched: 'astrid' }, { status: 202 })))
    expect(typing().isTyping).toBe(true)

    act(() => {
      window.dispatchEvent(new CustomEvent('chat_message_created', {
        detail: { channelId: 'c1', message: { id: 'r1', author: { isAIAgent: true } } },
      }))
    })
    expect(typing().isTyping).toBe(false)
  })

  it.each([
    ['nobody answers here', () => Response.json({ dispatched: 'none' }, { status: 202 })],
    ["the person's own computer has it", () => Response.json({ dispatched: 'own-computer' }, { status: 202 })],
    ['the request fails', () => Response.json({}, { status: 500 })],
  ])('go when %s', async (_name, reply) => {
    const { typing, sent } = await conversation(null)
    await act(async () => { answers.message(saved()); await sent })
    await act(async () => answers.reply(reply()))
    await waitFor(() => expect(typing().isTyping).toBe(false))
  })

  it('go when the message could not be sent', async () => {
    const { typing, sent } = await conversation(null)
    await act(async () => { answers.message(Response.json({}, { status: 500 })); await sent })
    expect(typing().isTyping).toBe(false)
  })

  it('show for a mention of her in a list', async () => {
    const { typing } = await conversation('list-1', '@[Astrid](astrid-id) what is due?')
    expect(typing().isTyping).toBe(true)
  })

  it('do not show when the core cannot say whose the message is', async () => {
    resetBrowserCoreRulesForTests()
    const { typing } = await conversation(null)
    expect(typing().isTyping).toBe(false)
  })

  it('do not show for a list message to nobody', async () => {
    const { typing } = await conversation('list-1')
    expect(typing().isTyping).toBe(false)
  })

  it('do not follow the person into another conversation', async () => {
    const { typing, rerender } = await conversation(null)
    rerender({ channelId: 'c2' })
    expect(typing().isTyping).toBe(false)
  })
})
