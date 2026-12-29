/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1377: what a person sees when the deployment's own service answers Messages:
 * the status in the conversation, and Settings with nothing to set up. Neither names
 * a computer or a provider, only the partner's assistant.
 */

import { act, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }))
vi.mock('@/lib/api', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/api')>()), ...api }))
const flags = vi.hoisted(() => ({ on: [] as string[] }))
vi.mock('@/contexts/feature-flag-context', () => ({
  useFeatureFlags: () => ({ isEnabled: (key: string) => flags.on.includes(key), isReady: true }),
}))
vi.mock('@/hooks/use-sse-subscription', () => ({ useSSESubscription: () => {} }))
vi.mock('@/lib/brand/config', async importOriginal => {
  const real = await importOriginal<typeof import('@/lib/brand/config')>()
  return { ...real, BRAND: { ...real.BRAND, agentIdentityName: 'Robin' } }
})

import { ChatMessageList } from '@/components/chat/ChatMessageList'
import { MessagesRunner } from '@/components/Settings/MessagesRunner'
import { useChatComputer } from '@/hooks/use-chat-computer'

const json = (body: unknown) => new Response(JSON.stringify(body))
const NAMES_ANOTHER = /computer|Claude|OpenAI|Gemini|API key/i

function Conversation() {
  const state = useChatComputer('c1')
  return <ChatMessageList messages={[]} currentUserId="me" isLoading={false} hasMore={false} onLoadMore={() => {}} computerState={state} />
}

const answer = (state: string) =>
  api.apiGet.mockImplementation(async () => json({
    enabled: false,
    answeredBy: 'service',
    computer: { online: false, lastSeenAt: null, name: null },
    requests: [{ messageId: 'm', channelId: 'c1', state, agentName: 'Robin', createdAt: '' }],
  }))

beforeEach(() => {
  vi.clearAllMocks()
  flags.on = ['messages_service']
})

describe('the status in the conversation', () => {
  it.each([
    ['waiting', 'Waiting for Robin…'],
    ['offline', "Robin isn't answering right now. Your message will wait until it can."],
    ['working', 'Robin is working…'],
  ])('says it is %s in the partner\'s own words', async (state, text) => {
    answer(state)
    render(<Conversation />)
    const status = await screen.findByRole('status')
    expect(status).toHaveTextContent(text)
    expect(status.textContent).not.toMatch(NAMES_ANOTHER)
  })

  it('asks for nothing when no service is set', async () => {
    flags.on = []
    answer('waiting')
    render(<Conversation />)
    await act(async () => {})
    expect(api.apiGet).not.toHaveBeenCalled()
  })
})

describe('Settings', () => {
  it('has nothing to choose, and says who runs it', async () => {
    api.apiGet.mockImplementation(async () => json({ modes: { claude: 'polling' }, messagesAnsweredBy: 'service' }))
    render(<MessagesRunner><div>model picker</div></MessagesRunner>)
    const note = await screen.findByTestId('messages-service-note')
    expect(note).toHaveTextContent('Your organization runs Robin here for everyone')
    expect(note.textContent).not.toMatch(NAMES_ANOTHER)
    expect(screen.queryByText('model picker')).toBeNull()
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })
})
