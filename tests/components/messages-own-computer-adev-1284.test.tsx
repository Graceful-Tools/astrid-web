/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1284: what a person sees of "I run it" for Messages — the choice on
 * Astrid's row in settings, and the status in the conversation.
 */

import type { ComponentProps } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }))
vi.mock('@/lib/api', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/api')>()), ...api }))
const flags = vi.hoisted(() => ({ on: true }))
vi.mock('@/contexts/feature-flag-context', () => ({ useFeatureFlags: () => ({ isEnabled: () => flags.on, isReady: true }) }))
const sse = vi.hoisted(() => ({ callback: null as null | ((event: unknown) => void) }))
vi.mock('@/hooks/use-sse-subscription', () => ({
  useSSESubscription: (_types: unknown, callback: (event: unknown) => void) => {
    sse.callback = callback
  },
}))

import { ChatMessageList } from '@/components/chat/ChatMessageList'
import { MessagesRunner } from '@/components/Settings/MessagesRunner'
import { useChatComputer } from '@/hooks/use-chat-computer'
import sdk from '@/packages/astrid-sdk/package.json'
import { CHAT_HARNESSES } from '@/packages/astrid-sdk/src/chat-harness'

const json = (body: unknown) => new Response(JSON.stringify(body))
let modes: Record<string, string>
let computer: { online: boolean; lastSeenAt: string | null; name: string | null; harness: string | null }

beforeEach(() => {
  vi.clearAllMocks()
  flags.on = true
  modes = { claude: 'polling', astrid: 'api' }
  computer = { online: false, lastSeenAt: null, name: null, harness: null }
  api.apiGet.mockImplementation(async (url: string) =>
    url.includes('agent-modes') ? json({ modes }) : json({ enabled: true, computer, requests: [] }),
  )
  api.apiPut.mockImplementation(async () => json({ modes }))
})

const renderRow = () => render(<MessagesRunner><div>model picker</div></MessagesRunner>)

describe("the choice on Astrid's row", () => {
  it('is not drawn where the server does not offer it', async () => {
    modes = { claude: 'polling' }
    renderRow()
    await act(async () => {})
    expect(screen.getByText('model picker')).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })

  it('says how fast each choice answers, and swaps the model picker for the setup steps', async () => {
    renderRow()
    expect(await screen.findByText('Replies in seconds. Uses your API key.')).toBeInTheDocument()
    expect(screen.getAllByRole('radio')).toHaveLength(2)

    fireEvent.click(screen.getByRole('radio', { name: 'I run it' }))

    expect(await screen.findByText(/Replies take longer, and only while your computer is on/)).toBeInTheDocument()
    expect(api.apiPut).toHaveBeenCalledWith('/api/v1/users/me/agent-modes', { agent: 'astrid', mode: 'polling' })
    expect(screen.queryByText('model picker')).toBeNull()
    const steps = screen.getByTestId('messages-computer-steps').querySelectorAll('li')
    expect(steps.length).toBeLessThanOrEqual(3)
    // The command asks for a key, so the step that shows it also makes one (ADEV-1285).
    // ADEV-1308: the space before `astrid-agent` was lost once, and the version must be the one we publish.
    const [major, minor] = sdk.version.split('.')
    expect(steps[1]).toHaveTextContent(`npx --yes --package=@gracefultools/astrid-sdk@${major}.${minor} astrid-agent chat --install --harness claude`)
    // ADEV-1372: how to change the model, after the command it changes.
    const note = screen.getByText('--model sonnet').parentElement!
    expect(note).toHaveTextContent('Uses Claude Opus. To use another model, add --model sonnet to the end of the command.')
    expect(steps[1]).toContainElement(note)
    expect(screen.getByText(/astrid-agent chat --install --harness claude$/).compareDocumentPosition(note)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(steps[1].querySelector('button')).toHaveTextContent(/Create credentials/)
    expect(steps[steps.length - 1].querySelector('button')).toHaveTextContent('Test')
    await waitFor(() => expect(screen.getByRole('radio', { name: 'I run it' })).toBeEnabled())
  })

  it('asks which agent, and names it in the steps, the command and the note (ADEV-1395)', async () => {
    modes = { astrid: 'polling' }
    renderRow()
    const agents = within(await screen.findByRole('radiogroup', { name: 'Which agent' })).getAllByRole('radio')
    // Every agent the published helper accepts, and no other. Claude Code is first and chosen.
    expect(agents).toHaveLength(CHAT_HARNESSES.length)
    expect(agents.map(agent => agent.textContent)).toEqual(['Claude Code', 'GitHub Copilot', 'Codex'])
    expect(agents[0]).toBeChecked()
    const row = screen.getByTestId('messages-runner')
    expect(row).toHaveTextContent('install Claude Code and sign in')
    expect(row).toHaveTextContent('Uses your own Claude plan.')

    fireEvent.click(agents[1])

    expect(agents[1]).toBeChecked()
    expect(row).toHaveTextContent('Uses your own GitHub Copilot plan.')
    expect(screen.getByText(/astrid-agent chat --install --harness copilot$/)).toBeInTheDocument()
    // The model note is about Claude's models; nothing else names Claude either.
    expect(screen.getByTestId('messages-computer-steps')).not.toHaveTextContent(/Claude|--model/)
    fireEvent.click(agents[2])
    expect(row).toHaveTextContent('install Codex and sign in')
    expect(row).toHaveTextContent('Uses your own ChatGPT plan.')
    expect(screen.getByText(/astrid-agent chat --install --harness codex$/)).toBeInTheDocument()
    // Which agent answers is for that computer to know: nothing is saved here.
    expect(api.apiPut).not.toHaveBeenCalled()
  })

  it("asks for Copilot's own sign-in first, and Claude Code's again when it is chosen back (ADEV-1436)", async () => {
    modes = { astrid: 'polling' }
    renderRow()
    const firstStep = () => screen.getByTestId('messages-computer-steps').querySelector('li')
    fireEvent.click(await screen.findByRole('radio', { name: 'GitHub Copilot' }))

    // The helper signs in through GitHub's command line, not through the Copilot program.
    expect(firstStep()).toHaveTextContent("On your computer, install GitHub's command line (gh). Then run gh auth login and sign in with the account that has Copilot.")
    expect(firstStep()).toContainElement(screen.getByText('gh auth login', { selector: 'code' }))

    fireEvent.click(screen.getByRole('radio', { name: 'Claude Code' }))

    expect(firstStep()).toHaveTextContent('On your computer, install Claude Code and sign in to it with your own plan.')
    expect(screen.queryByText('gh auth login')).toBeNull()
  })

  describe('the agent the computer really answers with (ADEV-1761)', () => {
    const agent = (name: string) => screen.findByRole('radio', { name })

    it('is the one the picker starts on', async () => {
      modes = { astrid: 'polling' }
      computer.harness = 'codex'
      renderRow()
      expect(await agent('Codex')).toBeChecked()
      expect(screen.getByText(/astrid-agent chat --install --harness codex$/)).toBeInTheDocument()
    })

    it('does not undo what the person picks, which changes only the command', async () => {
      modes = { astrid: 'polling' }
      computer.harness = 'codex'
      renderRow()
      fireEvent.click(await agent('GitHub Copilot'))
      // Test reads the computer again, which still answers with Codex.
      fireEvent.click(screen.getByRole('button', { name: 'Test' }))
      expect(await screen.findByText(/hasn't checked in/)).toBeInTheDocument()
      expect(await agent('GitHub Copilot')).toBeChecked()
      expect(screen.getByText(/--harness copilot$/)).toBeInTheDocument()
      expect(api.apiPut).not.toHaveBeenCalled()
    })

    it('is read once "I run it" is saved, since the server names no computer before that', async () => {
      api.apiPut.mockImplementation(async () => {
        computer.harness = 'codex'
        return json({ modes })
      })
      renderRow()
      fireEvent.click(await agent('I run it'))
      expect(await agent('Codex')).toBeChecked()
    })

    it.each([
      ['not known', null],
      ['one this page does not know', 'someone'],
    ])('is Claude Code when it is %s', async (_name, harness) => {
      modes = { astrid: 'polling' }
      computer.harness = harness
      renderRow()
      expect(await agent('Claude Code')).toBeChecked()
    })

    it('does not keep the steps back when it cannot be read', async () => {
      api.apiGet.mockImplementation(async (url: string) => {
        if (url.includes('agent-modes')) return json({ modes: { astrid: 'polling' } })
        throw new Error('offline')
      })
      renderRow()
      expect(await agent('Claude Code')).toBeChecked()
    })
  })

  describe('the line that says the computer has not changed yet (ADEV-1767)', () => {
    const agent = (name: string) => screen.findByRole('radio', { name })
    const line = () => screen.queryByText(/^Your computer still answers with/)

    beforeEach(() => {
      modes = { astrid: 'polling' }
      computer.harness = 'codex'
    })

    it('names the agent it still answers with, until Test finds the one that was picked', async () => {
      renderRow()
      expect(await agent('Codex')).toBeChecked()
      expect(line()).toBeNull()

      fireEvent.click(await agent('GitHub Copilot'))
      expect(line()).toHaveTextContent('Your computer still answers with Codex. To change that, run the command below on it.')
      expect(line()).toHaveAttribute('role', 'status')

      // The command was run on that computer.
      computer = { ...computer, online: true, harness: 'copilot' }
      fireEvent.click(screen.getByRole('button', { name: 'Test' }))
      await waitFor(() => expect(line()).toBeNull())
      expect(await agent('GitHub Copilot')).toBeChecked()
    })

    it('goes when the person picks the agent it answers with again', async () => {
      renderRow()
      fireEvent.click(await agent('GitHub Copilot'))
      expect(line()).not.toBeNull()
      fireEvent.click(await agent('Codex'))
      expect(line()).toBeNull()
    })

    it.each([
      ['not known', null],
      ['one this page does not know', 'someone'],
    ])("is not shown while the computer's agent is %s", async (_name, harness) => {
      computer.harness = harness
      renderRow()
      fireEvent.click(await agent('Codex'))
      expect(await agent('Codex')).toBeChecked()
      expect(line()).toBeNull()
    })

    it('is not shown once Astrid runs it', async () => {
      renderRow()
      fireEvent.click(await agent('GitHub Copilot'))
      fireEvent.click(await agent('Astrid runs it'))
      expect(await screen.findByText('model picker')).toBeInTheDocument()
      expect(line()).toBeNull()
    })
  })

  it('puts the choice back when saving fails', async () => {
    api.apiPut.mockRejectedValue(new Error('offline'))
    renderRow()
    fireEvent.click(await screen.findByRole('radio', { name: 'I run it' }))
    expect(await screen.findByText('model picker')).toBeInTheDocument()
  })

  it('tests the connection and shows when the computer was last seen', async () => {
    modes = { astrid: 'polling' }
    renderRow()
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }))
    expect(await screen.findByText(/hasn't checked in/)).toBeInTheDocument()

    computer = { online: true, lastSeenAt: '2026-12-27T00:00:00.000Z', name: 'Studio', harness: null }
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }))
    expect(await screen.findByText('Connected. Your computer answers Messages.')).toBeInTheDocument()
    expect(screen.getByText(/^Last seen/)).toBeInTheDocument()
  })
})

function Conversation({ channelId }: { channelId: string }) {
  const state = useChatComputer(channelId)
  return (
    <ChatMessageList messages={[]} currentUserId="me" isLoading={false} hasMore={false} onLoadMore={() => {}} computerState={state} />
  )
}

describe('the status in the conversation', () => {
  let requests: Array<{ messageId: string; channelId: string; state: string; agentName: string; createdAt: string }>
  const open = (state: string) => [{ messageId: 'm', channelId: 'c1', state, agentName: 'Claude', createdAt: '' }]
  const update = async (channelId = 'c1') => {
    await act(async () => sse.callback?.({ type: 'chat_computer_updated', data: { channelId } }))
  }

  beforeEach(() => {
    requests = []
    api.apiGet.mockImplementation(async () => json({ enabled: true, computer, requests }))
  })

  it('follows the message from waiting to working to answered', async () => {
    render(<Conversation channelId="c1" />)
    await act(async () => {})
    expect(screen.queryByTestId('chat-computer-status')).toBeNull()

    requests = open('waiting')
    await update()
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for your computer…')
    requests = open('working')
    await update()
    expect(screen.getByRole('status')).toHaveTextContent('Claude is working…')
    requests = []
    await update()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('draws the saved state once, over a typing event that says otherwise', () => {
    const typing = { isTyping: true, agentName: 'Astrid' }
    const list = (computerState: ComponentProps<typeof ChatMessageList>['computerState']) => (
      <ChatMessageList messages={[]} currentUserId="me" isLoading={false} hasMore={false} onLoadMore={() => {}}
        agentTyping={typing} computerState={computerState} />
    )
    const { rerender } = render(list({ state: 'working', agentName: 'Claude' }))
    expect(screen.getByRole('status')).toHaveTextContent('Claude is working…')
    rerender(list({ state: 'waiting', agentName: 'Claude' }))
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for your computer…')
    rerender(list(null))
    expect(screen.getByRole('status')).toHaveTextContent('Astrid is working…')
  })

  it('says so when the computer goes offline, which no event announces', async () => {
    vi.useFakeTimers()
    try {
      requests = open('waiting')
      render(<Conversation channelId="c1" />)
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(screen.getByRole('status')).toHaveTextContent('Waiting for your computer…')
      requests = open('offline')
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
      expect(screen.getByRole('status')).toHaveTextContent("Your computer looks offline. I'll answer when it's back.")
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks nothing while the feature is off', async () => {
    flags.on = false
    render(<Conversation channelId="c1" />)
    await act(async () => {})
    expect(api.apiGet).not.toHaveBeenCalled()
  })
})
