/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-413: "AI Agents" and "Connections" are one settings page with three
 * sections, and every connection is listed exactly once.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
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
vi.mock('@/lib/api', () => ({
  apiGet: async (url: string) =>
    new Response(
      JSON.stringify(
        url.includes('ai-credentials')
          ? { keys: { gemini: { hasKey: true, isValid: true } } }
          : { connections: connectionsMock.rows }
      )
    ),
  apiPut: vi.fn(),
  apiPost: vi.fn(),
  apiCall: vi.fn(),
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
