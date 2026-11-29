/**
 * @vitest-environment jsdom
 */

/**
 * The agent list (ADEV-413) and its Connect an agent flow (ADEV-416): per row,
 * Connect asks the one question — "I run it" or "Astrid runs it" — and then
 * shows the answer: that tool's steps from the connection catalog, or the
 * provider key. Manage shows what is already set up. The transport picker and
 * the per-agent setup panels are gone.
 *
 * The Codex row is the merged Codex/OpenAI option: its mode picks the live
 * identity (server-run → openai@, harness → codex@).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { AgentHub, AGENT_HUB_ROW_COUNT, AGENT_HUB_MODE_MAILBOXES } from '@/components/agent-hub'
import { isModeLockedToPolling, isModeSettableFor } from '@/lib/ai/agent-execution-mode'
import { BRAND } from '@/lib/brand/config'

const capabilities = vi.hoisted(() => ({ integrationMcp: true }))
vi.mock('@/lib/brand/capabilities', () => ({ CAPABILITIES: capabilities }))

vi.mock('@/components/webhook-settings-manager', () => ({
  WebhookSettingsManager: () => <div data-testid="webhook-manager" />,
}))
vi.mock('@/components/custom-agent-manager', () => ({
  CustomAgentManager: () => <div data-testid="custom-agent-manager" />,
}))

const putMock = vi.fn()
vi.mock('@/lib/api', () => ({
  // The hub reads the account's connections for each row's Connected status (ADEV-413).
  apiGet: async () => new Response(JSON.stringify({ connections: [] })),
  apiPut: (...args: unknown[]) => putMock(...args),
  apiPost: vi.fn(),
  apiCall: vi.fn(),
}))

function mockFetches(modes: Record<string, string>, keys: Record<string, { hasKey: boolean }> = {}) {
  global.fetch = vi.fn((url: string | URL | Request) => {
    const u = String(url)
    if (u.includes('/api/v1/users/me/agent-modes')) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ modes }) } as Response)
    }
    if (u.includes('/api/v1/users/me/ai-credentials')) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ keys }) } as Response)
    }
    if (u.includes('/api/v1/integrations/copilot/status')) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ connected: false }) } as Response)
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as Response)
  }) as typeof fetch
}

const ALL_POLLING = { claude: 'polling', openai: 'polling', copilot: 'polling', gemini: 'polling', codex: 'polling' }

/** The row element for an agent, found by its address. */
async function rowFor(mailbox: string): Promise<HTMLElement> {
  const address = await screen.findByText(`${mailbox}@${BRAND.agentEmailDomain}`)
  return address.closest('[data-agent-row]') as HTMLElement
}

describe('AgentHub', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    capabilities.integrationMcp = true
    putMock.mockResolvedValue({ json: async () => ({ modes: {} }) })
    mockFetches(ALL_POLLING)
  })

  it('lists every agent option including Custom Agents as a peer', async () => {
    render(<AgentHub />)

    for (const label of ['Claude', 'Codex', 'GitHub Copilot', 'Gemini', 'Custom Agents']) {
      expect(await screen.findByText(label)).toBeInTheDocument()
    }
  })

  it('shows codex@ as the Codex identity in polling mode, openai@ in api mode', async () => {
    render(<AgentHub />)
    expect(await screen.findByText(`codex@${BRAND.agentEmailDomain}`)).toBeInTheDocument()
    expect(screen.queryByText(`openai@${BRAND.agentEmailDomain}`)).not.toBeInTheDocument()

    mockFetches({ ...ALL_POLLING, openai: 'api' })
    // Fresh render with api mode stored for the merged row.
    render(<AgentHub />)
    expect(await screen.findByText(`openai@${BRAND.agentEmailDomain}`)).toBeInTheDocument()
  })

  it('links to the public coding-agent queue guide (AWTD-757)', async () => {
    render(<AgentHub />)

    const guideLink = await screen.findByRole('link', { name: /Connect my coding agent guide/i })
    expect(guideLink).toHaveAttribute('href', '/docs/loops')
  })

  it('hides the coding-agent queue guide when MCP is disabled (AWTD-757)', async () => {
    capabilities.integrationMcp = false
    render(<AgentHub />)

    expect(await screen.findByText(`claude@${BRAND.agentEmailDomain}`)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Connect my coding agent guide/i })).not.toBeInTheDocument()
  })

  it('manages Custom Agents on expand instead of offering modes', async () => {
    render(<AgentHub />)
    fireEvent.click(await screen.findByText('Custom Agents'))

    expect(await screen.findByTestId('custom-agent-manager')).toBeInTheDocument()
  })
})

describe('AgentHub — Connect an agent (ADEV-416)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    capabilities.integrationMcp = true
    putMock.mockResolvedValue({ json: async () => ({ modes: {} }) })
    mockFetches(ALL_POLLING)
  })

  it('offers Connect on every Not connected row, and no transport picker or setup panel', async () => {
    render(<AgentHub />)
    await screen.findByText(`claude@${BRAND.agentEmailDomain}`)

    expect(screen.getAllByTestId('connect-agent-open')).toHaveLength(AGENT_HUB_ROW_COUNT)
    fireEvent.click(await screen.findByText(`claude@${BRAND.agentEmailDomain}`))
    expect(screen.queryByRole('button', { name: /Native coding harness/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/claude mcp add/)).not.toBeInTheDocument()
  })

  it('asks one question: "I run it" or "Astrid runs it"', async () => {
    render(<AgentHub />)
    const row = await rowFor('claude')
    fireEvent.click(within(row).getByTestId('connect-agent-open'))

    expect(await screen.findByTestId('connect-agent-self')).toHaveTextContent('I run it')
    expect(screen.getByTestId('connect-agent-astrid')).toHaveTextContent('Astrid runs it')
    // Nothing else is asked until the question is answered.
    expect(screen.queryByTestId('connection-steps')).not.toBeInTheDocument()
    expect(screen.queryByPlaceholderText('sk-ant-...')).not.toBeInTheDocument()
  })

  it('"I run it" shows that tool\'s catalog steps, ending in Test, and stores the polling default', async () => {
    mockFetches({ ...ALL_POLLING, claude: 'api' })
    render(<AgentHub />)
    const row = await rowFor('claude')
    fireEvent.click(within(row).getByTestId('connect-agent-open'))
    fireEvent.click(await screen.findByTestId('connect-agent-self'))

    const steps = await screen.findByTestId('connection-steps')
    const items = within(steps).getAllByRole('listitem')
    expect(items.length).toBeLessThanOrEqual(3)
    expect(items.at(-1)).toHaveTextContent('Test')
    expect(await screen.findByTestId('connection-snippet-claude-code')).toHaveTextContent(/claude mcp add/)

    await waitFor(() =>
      expect(putMock).toHaveBeenCalledWith('/api/v1/users/me/agent-modes', {
        agent: 'claude',
        mode: 'polling',
      })
    )
  })

  it('"Astrid runs it" asks for the provider key and stores the api mode', async () => {
    render(<AgentHub />)
    const row = await rowFor('claude')
    fireEvent.click(within(row).getByTestId('connect-agent-open'))
    fireEvent.click(await screen.findByTestId('connect-agent-astrid'))

    expect(await screen.findByPlaceholderText('sk-ant-...')).toBeInTheDocument()
    expect(screen.getByTestId('connect-agent-key-note')).toHaveTextContent(/needs a key for Claude/)
    await waitFor(() =>
      expect(putMock).toHaveBeenCalledWith('/api/v1/users/me/agent-modes', { agent: 'claude', mode: 'api' })
    )
  })

  it('"Astrid runs it" reuses a provider key that is already stored', async () => {
    mockFetches(ALL_POLLING, { claude: { hasKey: true } })
    render(<AgentHub />)
    const row = await rowFor('claude')
    fireEvent.click(within(row).getByTestId('connect-agent-open'))
    fireEvent.click(await screen.findByTestId('connect-agent-astrid'))

    expect(await screen.findByTestId('connect-agent-key-note')).toHaveTextContent(/already under/)
  })

  it("saves the merged Codex row's mode against the openai mailbox", async () => {
    render(<AgentHub />)
    const row = await rowFor('codex')
    fireEvent.click(within(row).getByTestId('connect-agent-open'))
    fireEvent.click(await screen.findByTestId('connect-agent-astrid'))

    await waitFor(() =>
      expect(putMock).toHaveBeenCalledWith('/api/v1/users/me/agent-modes', {
        agent: 'openai',
        mode: 'api',
      })
    )
  })

  it('offers GitHub authorization, not a key field, for Copilot under "Astrid runs it"', async () => {
    render(<AgentHub />)
    const row = await rowFor('copilot')
    fireEvent.click(within(row).getByTestId('connect-agent-open'))
    fireEvent.click(await screen.findByTestId('connect-agent-astrid'))

    expect(await screen.findByRole('button', { name: /Authorize Copilot/ })).toBeInTheDocument()
    expect(screen.queryByPlaceholderText(/sk-/)).not.toBeInTheDocument()
  })
})

describe('AgentHub — Manage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    capabilities.integrationMcp = true
    putMock.mockResolvedValue({ json: async () => ({ modes: {} }) })
  })

  it('shows the inline key editor for a row Astrid runs', async () => {
    mockFetches({ ...ALL_POLLING, claude: 'api' }, { claude: { hasKey: true } })
    render(<AgentHub />)
    const row = await rowFor('claude')
    fireEvent.click(within(row).getAllByRole('button', { name: 'Manage' })[0])

    expect(await screen.findByPlaceholderText(/saved/i)).toBeInTheDocument()
  })

  it('reveals the webhook manager for an agent already on a webhook runtime', async () => {
    mockFetches({ ...ALL_POLLING, gemini: 'webhook' })
    render(<AgentHub />)
    fireEvent.click(await screen.findByText(`gemini@${BRAND.agentEmailDomain}`))

    expect(await screen.findByTestId('webhook-manager')).toBeInTheDocument()
  })

  it('explains the off state instead of showing any setup', async () => {
    mockFetches({ ...ALL_POLLING, claude: 'off' })
    render(<AgentHub />)
    fireEvent.click(await screen.findByText(`claude@${BRAND.agentEmailDomain}`))

    expect(await screen.findByText(/does not appear in assignee pickers/)).toBeInTheDocument()
    expect(screen.queryByText(/claude mcp add/)).not.toBeInTheDocument()
    expect(screen.queryByPlaceholderText('sk-ant-...')).not.toBeInTheDocument()
  })

  it('turns an agent off with the explicit off mode', async () => {
    mockFetches(ALL_POLLING)
    render(<AgentHub />)
    fireEvent.click(await screen.findByText(`claude@${BRAND.agentEmailDomain}`))
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }))

    await waitFor(() =>
      expect(putMock).toHaveBeenCalledWith('/api/v1/users/me/agent-modes', { agent: 'claude', mode: 'off' })
    )
  })
})

/**
 * task 42349da6 — no row can offer a mode the server will refuse.
 *
 * The bug this guards: the Muse row writes the `muse` mailbox, which has no
 * server executor, and setAgentExecutionMode rejected EVERY mode for such a
 * mailbox. So "Astrid runs it", "Off" and "Webhook server" all PUT and got a
 * 400 back. The Codex row escaped only because its modeMailbox is `openai`.
 *
 * It survived because the tests above mock apiPut, so the client never sees a
 * rejection, and nothing held this table against the server's rules. This case
 * is that missing join — it reads ROWS and asks the real predicate, so adding
 * a harness agent to the hub fails here rather than in someone's console.
 */
describe('the hub only offers modes the server accepts (task 42349da6)', () => {
  it.each([...AGENT_HUB_MODE_MAILBOXES])('%s takes the modes its row can send', mailbox => {
    // Every row offers "I run it" and "Off", so both must always be settable.
    expect(isModeSettableFor(mailbox, 'polling'), `${mailbox} polling`).toBe(true)
    expect(isModeSettableFor(mailbox, 'off'), `${mailbox} off`).toBe(true)

    // "Astrid runs it" is offered only when the agent has a server executor —
    // and is settable exactly then.
    const serverRun = !isModeLockedToPolling(mailbox)
    expect(isModeSettableFor(mailbox, 'api'), `${mailbox} api`).toBe(serverRun)
  })

  it('Muse is no longer a locked row: Meta\'s Model API runs it (AWTD-1053)', () => {
    // Muse was this guard's locked example. Today no hub row is locked — the
    // Codex row points at `openai` — so the it.each above covers the unlocked
    // half only. A harness-only row added later is caught by it.each again.
    expect(AGENT_HUB_MODE_MAILBOXES).toContain('muse')
    expect(isModeLockedToPolling('muse')).toBe(false)
  })
})

describe('the Muse row, which Astrid can now run (AWTD-1053)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFetches({ muse: 'polling' })
    putMock.mockResolvedValue({ json: () => Promise.resolve({ modes: { muse: 'off' } }) })
  })

  it('offers "Astrid runs it", since a Meta key gives the server an executor', async () => {
    render(<AgentHub />)
    const row = await rowFor('muse')
    fireEvent.click(within(row).getByTestId('connect-agent-open'))

    expect(await screen.findByTestId('connect-agent-astrid')).toHaveTextContent(
      new RegExp(`${BRAND.appName} runs it`)
    )
  })

  it('still tells a polling user their own Muse setup does the work', async () => {
    render(<AgentHub />)
    const muse = await screen.findByText('Muse')
    fireEvent.click(muse)
    expect(await screen.findByText(/Your own Muse setup does the work/)).toBeTruthy()
  })
})
