/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-413: "AI Agents" and "Connections" are one settings page with three
 * sections, and every connection is listed exactly once.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import AgentsAndConnectionsSettings from '@/components/Settings/AgentsAndConnectionsSettings'
import SettingsHub from '@/components/Settings/SettingsHub'
import { renderSettingsPage } from '@/components/Settings/settings-pages'
import { agentsConnectionsRedirectTarget } from '@/lib/settings/agents-connections-redirect'
import { BRAND } from '@/lib/brand/config'
import type { V1Connection } from '@/lib/api-contracts/v1-ios-shapes'

vi.mock('@/lib/brand/capabilities', () => ({
  CAPABILITIES: { integrationMcp: true, githubConnection: false, codingAgent: false },
}))
vi.mock('next-auth/react', () => ({ signOut: vi.fn() }))
vi.mock('@/hooks/use-project-mode', () => ({ useProjectMode: () => false }))
vi.mock('@/components/webhook-settings-manager', () => ({ WebhookSettingsManager: () => <div /> }))
vi.mock('@/components/custom-agent-manager', () => ({ CustomAgentManager: () => <div /> }))
vi.mock('@/components/github-copilot-mcp-setup', () => ({ GitHubCopilotMcpSetup: () => <div /> }))
vi.mock('@/components/oauth-app-manager', () => ({ OAuthAppManager: () => <div data-testid="oauth-app-manager" /> }))
vi.mock('@/components/Settings/GitHubConnectionCard', () => ({ GitHubConnectionCard: () => <div /> }))

const connectionsMock = vi.hoisted(() => ({ rows: [] as unknown[] }))
const keysMock = vi.hoisted(() => ({ extra: {} as Record<string, unknown> }))
const apiCall = vi.hoisted(() => vi.fn())
/** When set, answers the page's key-list requests, so a test can hold and reorder them. */
const keyRequests = vi.hoisted(() => ({ answer: null as null | (() => Promise<Response>) }))
vi.mock('@/lib/api', () => ({
  apiGet: async (url: string) =>
    url.includes('agent-modes') ? global.fetch(url)
    : url.includes('ai-credentials') && keyRequests.answer ? keyRequests.answer() : new Response(
      JSON.stringify(
        url.includes('ai-credentials')
          ? { keys: { gemini: { hasKey: true, isValid: true }, ...keysMock.extra } }
          : { connections: connectionsMock.rows }
      )
    ),
  apiPut: vi.fn(),
  apiPost: vi.fn(),
  apiCall,
  apiDelete: vi.fn(),
}))

function row(over: Partial<V1Connection>): V1Connection {
  return {
    id: 'x',
    kind: 'accessToken',
    category: 'token',
    owner: null,
    name: 'x',
    actsAs: null,
    scopes: ['*'],
    createdAt: '2026-11-01T00:00:00.000Z',
    lastUsedAt: null,
    expiresAt: null,
    status: 'active',
    revocable: true,
    manageIn: 'connections',
    ...over,
  }
}

const FIXTURE: V1Connection[] = [
  row({ id: 'claude-token', name: 'Claude loop token', actsAs: `claude@${BRAND.agentEmailDomain}` }),
  row({ id: 'script', kind: 'oauthClient', category: 'app', owner: 'you', name: 'My nightly script' }),
  row({ id: 'webhook', kind: 'webhook', category: 'webhook', name: 'hooks.example.test', manageIn: 'agents' }),
]

function mockFetches() {
  global.fetch = vi.fn((url: string | URL | Request) => {
    const u = String(url)
    const body = u.includes('agent-modes')
      ? { modes: { claude: 'polling', openai: 'polling', copilot: 'polling', gemini: 'polling', muse: 'polling' } }
      : u.includes('ai-credentials')
        ? { keys: { gemini: { hasKey: true, isValid: true } } }
        : u.includes('copilot/status')
          ? { connected: false }
          : {}
    return Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response)
  }) as typeof fetch
}

const section = (name: string) =>
  document.querySelector(`[data-agents-connections-section="${name}"]`) as HTMLElement

describe('Agents & Connections page (ADEV-413)', () => {
  beforeEach(() => {
    connectionsMock.rows = FIXTURE
    keysMock.extra = {}
    keyRequests.answer = null
    apiCall.mockReset()
    mockFetches()
  })

  it('renders the Agents, Can access, and Astrid can access sections in that order', async () => {
    render(<AgentsAndConnectionsSettings onNavigate={vi.fn()} />)
    await screen.findByText(`claude@${BRAND.agentEmailDomain}`)

    const sections = [...document.querySelectorAll('[data-agents-connections-section]')].map(el =>
      el.getAttribute('data-agents-connections-section')
    )
    expect(sections).toEqual(['agents', 'access-astrid', 'astrid-accesses'])
  })

  it('lists each connection exactly once, in the section it belongs to', async () => {
    render(<AgentsAndConnectionsSettings onNavigate={vi.fn()} />)
    // The Claude token is on the Claude row; open the row to see it.
    fireEvent.click(await screen.findByText(`claude@${BRAND.agentEmailDomain}`))

    expect(await within(section('agents')).findByText('Claude loop token')).toBeInTheDocument()
    expect(await within(section('access-astrid')).findByText('My nightly script')).toBeInTheDocument()
    expect(await within(section('astrid-accesses')).findByText('hooks.example.test')).toBeInTheDocument()

    for (const name of ['Claude loop token', 'My nightly script', 'hooks.example.test']) {
      expect(screen.getAllByText(name)).toHaveLength(1)
    }
  })

  it('marks an agent Connected only when it has a connection, and says Not connected otherwise', async () => {
    render(<AgentsAndConnectionsSettings onNavigate={vi.fn()} />)
    await screen.findByText(`claude@${BRAND.agentEmailDomain}`)

    const claudeRow = screen.getByText('Claude').closest('.border') as HTMLElement
    expect(await within(claudeRow).findByText('Connected')).toBeInTheDocument()

    const geminiRow = screen.getByText('Gemini').closest('.border') as HTMLElement
    expect(within(geminiRow).getByText('Not connected')).toBeInTheDocument()
    expect(screen.queryByText('Needs setup')).toBeNull()
  })

  it('keeps the developer tools reachable under the collapsed "API" row, not as a top-level card', async () => {
    render(<AgentsAndConnectionsSettings onNavigate={vi.fn()} />)
    await screen.findByText(`claude@${BRAND.agentEmailDomain}`)

    expect(screen.queryByTestId('oauth-app-manager')).toBeNull()
    fireEvent.click(screen.getByTestId('something-else-toggle'))
    expect(screen.getByTestId('oauth-app-manager')).toBeInTheDocument()
  })

  it('names the agent a stored provider key runs', async () => {
    render(<AgentsAndConnectionsSettings onNavigate={vi.fn()} />)
    const key = await within(await screen.findByText('Provider keys').then(el => el.parentElement!)).findByText(
      'Used by Gemini'
    )
    expect(key).toBeInTheDocument()
  })

  it('ADEV-1220: Manage on a key shows that key, on an agent you run yourself too', async () => {
    const scrolled: Element[] = []
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
      scrolled.push(this)
    })
    render(<AgentsAndConnectionsSettings onNavigate={vi.fn()} />)
    await screen.findByText('Used by Gemini')
    const geminiKey = document.querySelector('[data-provider-key="gemini"]') as HTMLElement
    fireEvent.click(within(geminiKey).getByRole('button', { name: 'Manage' }))

    const geminiRow = document.querySelector('[data-agent-row="gemini"]') as HTMLElement
    expect(await within(geminiRow).findByRole('button', { name: 'Test' })).toBeInTheDocument()
    expect(scrolled).toEqual([geminiRow])
  })

  it('ADEV-1226: a pasted Copilot key can be removed, since its row only offers GitHub sign-in', async () => {
    keysMock.extra = { copilot: { hasKey: true } }
    apiCall.mockImplementation(async () => {
      keysMock.extra = {}
      return new Response('{}')
    })
    render(<AgentsAndConnectionsSettings onNavigate={vi.fn()} />)
    await screen.findByText('Used by Gemini')
    const copilotKey = document.querySelector('[data-provider-key="copilot"]') as HTMLElement

    expect(within(copilotKey).queryByRole('button', { name: 'Manage' })).toBeNull()
    fireEvent.click(within(copilotKey).getByRole('button', { name: 'Remove' }))

    await waitFor(() => expect(document.querySelector('[data-provider-key="copilot"]')).toBeNull())
    expect(apiCall).toHaveBeenCalledWith('/api/v1/users/me/ai-credentials', {
      method: 'DELETE',
      body: JSON.stringify({ serviceId: 'copilot' }),
    })
  })

  it('ADEV-1226: an older answer does not bring a removed key back', async () => {
    const keys = (...services: string[]) =>
      new Response(JSON.stringify({ keys: Object.fromEntries(services.map(s => [s, { hasKey: true }])) }))
    const pending: Array<(response: Response) => void> = []
    keyRequests.answer = async () => keys('gemini', 'openclaw', 'copilot')
    apiCall.mockImplementation(async () => new Response('{}'))
    render(<AgentsAndConnectionsSettings onNavigate={vi.fn()} />)
    await screen.findByText('Used by Gemini')
    const keyRow = (service: string) => document.querySelector(`[data-provider-key="${service}"]`) as HTMLElement

    keyRequests.answer = () => new Promise<Response>(resolve => pending.push(resolve))
    fireEvent.click(within(keyRow('openclaw')).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(pending).toHaveLength(1))
    fireEvent.click(within(keyRow('copilot')).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(pending).toHaveLength(2))

    // The second refresh answers first; the first one, from before the second removal, comes last.
    await act(async () => pending[1](keys('gemini')))
    await act(async () => pending[0](keys('gemini', 'copilot')))
    expect(keyRow('gemini')).toBeInTheDocument()
    expect(keyRow('copilot')).toBeNull()
  })

  it('ADEV-1226: keeps the other keys listed when the refresh after a removal fails', async () => {
    keysMock.extra = { openclaw: { hasKey: true } }
    apiCall.mockImplementation(async () => new Response('{}'))
    render(<AgentsAndConnectionsSettings onNavigate={vi.fn()} />)
    await screen.findByText('Used by Gemini')
    const keyRow = (service: string) => document.querySelector(`[data-provider-key="${service}"]`) as HTMLElement

    const refresh = vi.fn(() => Promise.reject(new Error('offline')))
    keyRequests.answer = refresh
    fireEvent.click(within(keyRow('openclaw')).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(refresh).toHaveBeenCalled())
    await act(async () => {})

    expect(keyRow('gemini')).toBeInTheDocument()
    expect(keyRow('openclaw')).toBeNull()
  })

  describe('ADEV-1471: the page reads the provider keys once', () => {
    const listed = () => document.querySelector('[data-provider-key="gemini"]')
    const geminiRow = () => document.querySelector('[data-agent-row="gemini"]') as HTMLElement
    const answer = (keys: object) => new Response(JSON.stringify({ keys }))

    /** Opens the Gemini row and removes its key there. */
    const removeOnRow = () =>
      fireEvent.click(geminiRow().querySelector('.lucide-trash-2, .lucide-trash2')?.closest('button') as HTMLElement)

    it('one request serves the agent rows and the list of keys', async () => {
      const read = vi.fn(async () => answer({ gemini: { hasKey: true } }))
      keyRequests.answer = read
      render(<AgentsAndConnectionsSettings onNavigate={vi.fn()} />)
      await screen.findByText('Used by Gemini')
      fireEvent.click(await screen.findByText(`gemini@${BRAND.agentEmailDomain}`))
      expect(await within(geminiRow()).findByRole('button', { name: 'Test' })).toBeInTheDocument()
      expect(read).toHaveBeenCalledTimes(1)
    })

    it('a key removed on the row leaves both, though an older answer still has it', async () => {
      const pending: Array<(response: Response) => void> = []
      keyRequests.answer = async () => answer({ gemini: { hasKey: true } })
      apiCall.mockImplementation(async () => new Response('{}'))
      render(<AgentsAndConnectionsSettings onNavigate={vi.fn()} />)
      await screen.findByText('Used by Gemini')
      fireEvent.click(await screen.findByText(`gemini@${BRAND.agentEmailDomain}`))
      await within(geminiRow()).findByRole('button', { name: 'Test' })

      // Replace the key, then remove it before the refresh after the first has answered.
      keyRequests.answer = () => new Promise<Response>(resolve => pending.push(resolve))
      fireEvent.change(geminiRow().querySelector('input[type="password"]') as HTMLInputElement, { target: { value: 'new' } })
      fireEvent.click(within(geminiRow()).getByRole('button', { name: 'Save' }))
      await waitFor(() => expect(pending).toHaveLength(1))
      await waitFor(() => expect(within(geminiRow()).getByRole('button', { name: 'Test' })).toBeEnabled())
      removeOnRow()

      // Gone from both before the refresh after the removal has answered.
      await waitFor(() => expect(listed()).toBeNull())
      expect(within(geminiRow()).queryByRole('button', { name: 'Test' })).toBeNull()
      expect(pending).toHaveLength(2)

      await act(async () => pending[1](answer({})))
      await act(async () => pending[0](answer({ gemini: { hasKey: true } })))
      expect(listed()).toBeNull()
      expect(within(geminiRow()).queryByRole('button', { name: 'Test' })).toBeNull()
    })

    it('a key removed on the row stays removed when the refresh after it fails', async () => {
      keyRequests.answer = async () => answer({ gemini: { hasKey: true }, openclaw: { hasKey: true } })
      apiCall.mockImplementation(async () => new Response('{}'))
      render(<AgentsAndConnectionsSettings onNavigate={vi.fn()} />)
      await screen.findByText('Used by Gemini')
      fireEvent.click(await screen.findByText(`gemini@${BRAND.agentEmailDomain}`))
      await within(geminiRow()).findByRole('button', { name: 'Test' })

      const refresh = vi.fn(() => Promise.reject(new Error('offline')))
      keyRequests.answer = refresh
      removeOnRow()
      await waitFor(() => expect(refresh).toHaveBeenCalled())
      await act(async () => {})

      expect(listed()).toBeNull()
      expect(document.querySelector('[data-provider-key="openclaw"]')).toBeInTheDocument()
    })
  })

  describe('ADEV-1220: a stored key with no agent row', () => {
    const keyRow = (service: string) => document.querySelector(`[data-provider-key="${service}"]`) as HTMLElement

    beforeEach(() => {
      keysMock.extra = { openclaw: { hasKey: true, isValid: false } }
    })

    it('can be removed, and leaves the other keys alone', async () => {
      apiCall.mockImplementation(async () => {
        keysMock.extra = {}
        return new Response('{}')
      })
      render(<AgentsAndConnectionsSettings onNavigate={vi.fn()} />)
      await screen.findByText('Used by Gemini')

      expect(within(keyRow('gemini')).queryByRole('button', { name: 'Remove' })).toBeNull()
      fireEvent.click(within(keyRow('openclaw')).getByRole('button', { name: 'Remove' }))

      await waitFor(() => expect(keyRow('openclaw')).toBeNull())
      expect(apiCall).toHaveBeenCalledTimes(1)
      expect(apiCall).toHaveBeenCalledWith('/api/v1/users/me/ai-credentials', {
        method: 'DELETE',
        body: JSON.stringify({ serviceId: 'openclaw' }),
      })
      expect(keyRow('gemini')).toBeInTheDocument()
    })

    it('stays listed when removing it fails', async () => {
      apiCall.mockRejectedValue(new Error('offline'))
      render(<AgentsAndConnectionsSettings onNavigate={vi.fn()} />)
      await screen.findByText('Used by Gemini')
      const button = within(keyRow('openclaw')).getByRole('button', { name: 'Remove' })
      fireEvent.click(button)

      await waitFor(() => expect(apiCall).toHaveBeenCalled())
      await waitFor(() => expect(button).toBeEnabled())
      expect(keyRow('openclaw')).toBeInTheDocument()
    })
  })
})

describe('settings hub and routes (ADEV-413)', () => {
  it('has one card for Agents & Connections and none for the two old pages', () => {
    const { container } = render(<SettingsHub onNavigate={vi.fn()} />)
    expect(container.querySelector('[data-settings-page="agents-connections"]')).not.toBeNull()
    expect(container.querySelector('[data-settings-page="agents"]')).toBeNull()
    expect(container.querySelector('[data-settings-page="connections"]')).toBeNull()
  })

  it('still opens the merged page for the retired page keys', () => {
    const keys = ['agents-connections', 'agents', 'connections', 'api-access']
    const kinds = keys.map(key => (renderSettingsPage(key, { onNavigate: vi.fn() }) as { type: unknown }).type)
    expect(new Set(kinds).size).toBe(1)
  })

  it('redirects the old routes to the merged page and keeps the query string', () => {
    expect(agentsConnectionsRedirectTarget({})).toBe('/settings/agents-connections')
    expect(agentsConnectionsRedirectTarget({ github: 'synced', tag: ['a', 'b'] })).toBe(
      '/settings/agents-connections?github=synced&tag=a&tag=b'
    )
  })
})
