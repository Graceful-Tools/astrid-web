/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1221 (Jon, 2026-12-24): the Agents & Connections page says less and works
 * like iPhone. Each agent row carries the three-way choice itself (I run it /
 * Astrid runs it / Off) with one short line for the selected one, instead of
 * hiding it behind Connect or Manage, "Change how it connects" and "Turn off".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import AgentsAndConnectionsSettings from '@/components/Settings/AgentsAndConnectionsSettings'
import { BRAND } from '@/lib/brand/config'

vi.mock('@/lib/brand/capabilities', () => ({
  CAPABILITIES: { integrationMcp: true, githubConnection: false, codingAgent: false },
}))
vi.mock('@/components/webhook-settings-manager', () => ({
  WebhookSettingsManager: () => <div data-testid="webhook-manager" />,
}))
vi.mock('@/components/custom-agent-manager', () => ({ CustomAgentManager: () => <div /> }))
vi.mock('@/components/oauth-app-manager', () => ({ OAuthAppManager: () => <div data-testid="oauth-app-manager" /> }))

const putMock = vi.fn()
vi.mock('@/lib/api', () => ({
  // The hub's modes come from `mockModes`; Astrid's own row asks with no answer of its own here.
  apiGet: async (url: string) =>
    url.includes('agent-modes')
      ? global.fetch(url)
      : new Response(JSON.stringify({ connections: [], keys: {}, agents: [] })),
  apiPut: (...args: unknown[]) => putMock(...args),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  apiCall: vi.fn(),
  apiDelete: vi.fn(),
}))

function mockModes(modes: Record<string, string>) {
  global.fetch = vi.fn((url: string | URL | Request) => {
    const u = String(url)
    const body = u.includes('agent-modes')
      ? { modes }
      : u.includes('ai-credentials')
        ? { keys: {} }
        : u.includes('copilot/status')
          ? { connected: false }
          : {}
    return Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response)
  }) as typeof fetch
  putMock.mockImplementation(async (_url: string, body: { agent: string; mode: string }) => ({
    json: async () => ({ modes: { ...modes, [body.agent]: body.mode } }),
  }))
}

const POLLING = { claude: 'polling', openai: 'polling', copilot: 'polling', gemini: 'polling', muse: 'polling' }

async function claudeRow(): Promise<HTMLElement> {
  render(<AgentsAndConnectionsSettings onNavigate={vi.fn()} />)
  const address = await screen.findByText(`claude@${BRAND.agentEmailDomain}`)
  return address.closest('[data-agent-row]') as HTMLElement
}
const choice = (row: HTMLElement, name: string) => within(row).getByRole('radio', { name })

describe('the three-way choice is on every agent row (ADEV-1221)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockModes(POLLING)
  })

  it('shows I run it, Astrid runs it and Off, with the stored one selected', async () => {
    const row = await claudeRow()
    expect(within(row).getAllByRole('radio').map(el => el.textContent)).toEqual([
      'I run it',
      `${BRAND.appName} runs it`,
      'Off',
    ])
    expect(choice(row, 'I run it')).toHaveAttribute('aria-checked', 'true')
    expect(choice(row, 'Off')).toHaveAttribute('aria-checked', 'false')
  })

  it.each([
    ['Off', 'off', 'polling'],
    [`${BRAND.appName} runs it`, 'api', 'polling'],
    ['I run it', 'polling', 'off'],
  ])('%s is one tap and stores %s', async (label, mode, from) => {
    mockModes({ ...POLLING, claude: from })
    const row = await claudeRow()
    fireEvent.click(choice(row, label))
    await waitFor(() =>
      expect(putMock).toHaveBeenCalledWith('/api/v1/users/me/agent-modes', { agent: 'claude', mode })
    )
    // "I run it" also opens the setup steps over the row (ADEV-1381), so the row is behind a dialog.
    await waitFor(() =>
      expect(within(row).getByRole('radio', { name: label, hidden: true })).toHaveAttribute('aria-checked', 'true')
    )
    expect(screen.queryAllByTestId('connect-agent-dialog')).toHaveLength(mode === 'polling' ? 1 : 0)
  })

  it('asks for the key right on the row once Astrid runs it', async () => {
    const row = await claudeRow()
    fireEvent.click(choice(row, `${BRAND.appName} runs it`))
    expect(await within(row).findByPlaceholderText('sk-ant-...')).toBeInTheDocument()
  })

  it('does not replace a webhook server when I run it is tapped again', async () => {
    mockModes({ ...POLLING, claude: 'webhook' })
    const row = await claudeRow()
    expect(choice(row, 'I run it')).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(choice(row, 'I run it'))
    expect(putMock).not.toHaveBeenCalled()
    fireEvent.click(within(row).getByText('Claude'))
    expect(await within(row).findByTestId('webhook-manager')).toBeInTheDocument()
  })

  it('opens the setup steps from Connect without asking who runs it again', async () => {
    const row = await claudeRow()
    fireEvent.click(within(row).getByTestId('connect-agent-open'))
    expect(await screen.findByTestId('connection-steps')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /guide/i })).toHaveAttribute('href', '/docs/loops')
  })
})

describe('the page explains itself once (ADEV-1221)', () => {
  beforeEach(() => mockModes(POLLING))

  it('has no intro, section paragraphs or tip card', async () => {
    await claudeRow()
    for (const gone of [/Pick who runs each agent/, /Each agent has its own address/, /Tip: Control agent behavior/, /Tools that act as you/, /native harness polling/]) {
      expect(screen.queryByText(gone)).toBeNull()
    }
  })

  it('calls the developer tools API, in plain words, with one docs link', async () => {
    await claudeRow()
    const toggle = screen.getByTestId('something-else-toggle')
    expect(toggle).toHaveTextContent(/^API/)
    fireEvent.click(toggle)
    expect(screen.getByTestId('oauth-app-manager')).toBeInTheDocument()
    expect(document.querySelectorAll('a[href="/docs"]')).toHaveLength(1)
  })
})
