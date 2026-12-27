// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatPanel } from '@/components/chat/ChatPanel'
import { useListChatChannel } from '@/hooks/use-list-chat-channel'

vi.mock('@/lib/i18n/client', () => ({ useTranslations: () => ({ t: (key: string) => key }) }))
vi.mock('@/components/chat/ChatInput', () => ({ ChatInput: () => <div data-testid="composer" /> }))
vi.mock('@/hooks/use-chat-computer', () => ({ useChatComputer: () => null }))
vi.mock('@/hooks/use-identifier-link-context', () => ({ useIdentifierLinkContext: () => undefined }))

const user = { id: 'u1', email: 'u1@example.test' }

/** The channel lookup and the panel joined as TaskManager joins them. */
function Messages({ list = 'my-tasks' }: { list?: string }) {
  const { channelId, isLoading, error, retry } = useListChatChannel({ listId: null, virtualListType: list, userId: 'u1' })
  return (
    <ChatPanel channelId={channelId} isLoading={isLoading} channelError={error} onRetryChannel={retry} currentUser={user} listMembers={[]} />
  )
}

let failing: 'channel' | 'messages' | null
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const isChannel = init?.method === 'POST'
    if (failing === (isChannel ? 'channel' : 'messages')) return Response.json({ error: 'down' }, { status: 500 })
    if (!isChannel) return Response.json({ messages: [], hasMore: false, nextCursor: null })
    return Response.json({ channel: { id: 'chan-1' } })
  }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Messages that could not be loaded can be tried again (ADEV-1343)', () => {
  it.each(['channel', 'messages'] as const)('says so and loads on Retry when the %s request failed', async request => {
    failing = request
    render(<Messages />)
    expect(await screen.findByText('chat.loadFailed')).toBeTruthy()

    failing = null
    fireEvent.click(screen.getByRole('button', { name: 'actions.retry' }))
    expect(await screen.findByText('chat.empty')).toBeTruthy()
    expect(screen.getByTestId('composer')).toBeTruthy()
    expect(screen.queryByText('chat.loadFailed')).toBeNull()
  })

  it('still offers Retry when the second try fails too', async () => {
    failing = 'channel'
    render(<Messages />)
    fireEvent.click(await screen.findByRole('button', { name: 'actions.retry' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    expect(await screen.findByRole('button', { name: 'actions.retry' })).toBeTruthy()
  })

  it("does not show one list's late failure on the list opened after it", async () => {
    failing = null
    let failFirst = () => {}
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => {
      failFirst = () => resolve(Response.json({ error: 'down' }, { status: 500 }))
    }))
    const { rerender } = render(<Messages />)
    rerender(<Messages list="today" />)
    expect(await screen.findByText('chat.empty')).toBeTruthy()
    failFirst()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(screen.queryByText('chat.loadFailed')).toBeNull()
    expect(screen.getByText('chat.empty')).toBeTruthy()
  })
})
