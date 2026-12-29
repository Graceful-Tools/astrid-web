/**
 * @vitest-environment jsdom
 */

/**
 * The agent list (ADEV-413, ADEV-1221): each row carries the choice "I run it",
 * "Astrid runs it" or "Off". Connect shows that tool's steps from the connection
 * catalog; a provider key is asked for on the row. Manage shows what is already
 * set up. The transport picker and the per-agent setup panels are gone.
 *
 * The Codex row is the merged Codex/OpenAI option: its mode picks the live
 * identity (server-run → openai@, harness → codex@).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { AgentHub, agentHubRowCount, agentHubModeMailboxes } from '@/components/agent-hub'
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
  // The hub reads the account's connections for each row's Connected status (ADEV-413), and the
  // agent modes and provider status, which each test answers through `mockFetches` (ADEV-1471).
  apiGet: async (url: string) =>
    /agent-modes|ai-credentials|copilot\/status/.test(url)
      ? global.fetch(url)
      : new Response(JSON.stringify({ connections: [] })),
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

const choose = (row: HTMLElement, name: string | RegExp) =>
  fireEvent.click(within(row).getByRole('radio', { name }))

describe('AgentHub', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    capabilities.integrationMcp = true
    putMock.mockImplementation(async (_url: string, body: { agent: string; mode: string }) => ({
      json: async () => ({ modes: { ...ALL_POLLING, [body.agent]: body.mode } }),
    }))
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

  it('links to the public coding-agent queue guide from the setup steps (AWTD-757)', async () => {
    render(<AgentHub />)
    fireEvent.click(within(await rowFor('claude')).getByTestId('connect-agent-open'))

    const guideLink = await screen.findByRole('link', { name: /Connect my coding agent guide/i })
    expect(guideLink).toHaveAttribute('href', '/docs/loops')
  })

  it('hides the coding-agent queue guide when MCP is disabled (AWTD-757)', async () => {
    capabilities.integrationMcp = false
    render(<AgentHub />)
    fireEvent.click(within(await rowFor('claude')).getByTestId('connect-agent-open'))

    expect(await screen.findByTestId('connect-agent-dialog')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Connect my coding agent guide/i })).not.toBeInTheDocument()
  })

  it('manages Custom Agents on expand instead of offering modes', async () => {
    render(<AgentHub />)
    fireEvent.click(await screen.findByText('Custom Agents'))

    expect(await screen.findByTestId('custom-agent-manager')).toBeInTheDocument()
  })
})

describe('AgentHub — overlapping saves and keyboard (ADEV-1225)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    capabilities.integrationMcp = true
    mockFetches(ALL_POLLING)
  })

  it('ADEV-1225: an older response does not replace a newer choice', async () => {
    let finishGemini: (value: unknown) => void = () => {}
    putMock.mockImplementation((_url: string, body: { agent: string; mode: string }) => {
      if (body.agent === 'gemini') {
        return new Promise(resolve => {
          finishGemini = resolve
        })
      }
      return Promise.resolve({
        json: async () => ({ modes: { ...ALL_POLLING, gemini: 'off', claude: 'off' } }),
      })
    })
    render(<AgentHub />)
    const gemini = await rowFor('gemini')
    const claude = await rowFor('claude')

    choose(gemini, 'Off')
    choose(claude, 'Off')
    await waitFor(() => expect(within(claude).getByRole('radio', { name: 'Off' })).toHaveAttribute('aria-checked', 'true'))

    // Gemini's response was read before Claude's save and still says Claude is polling.
    finishGemini({ json: async () => ({ modes: { ...ALL_POLLING, gemini: 'off' } }) })
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(within(claude).getByRole('radio', { name: 'Off' })).toHaveAttribute('aria-checked', 'true')
  })

  it('ADEV-1225: the choices are one Tab stop and the arrow keys move between them', async () => {
    putMock.mockImplementation(async (_url: string, body: { agent: string; mode: string }) => ({
      json: async () => ({ modes: { ...ALL_POLLING, [body.agent]: body.mode } }),
    }))
    render(<AgentHub />)
    const row = await rowFor('gemini')
    const radios = within(row).getAllByRole('radio')

    expect(radios.map(radio => radio.getAttribute('tabindex'))).toEqual(['0', '-1', '-1'])

    radios[0].focus()
    fireEvent.keyDown(radios[0], { key: 'ArrowRight' })
    await waitFor(() => expect(putMock).toHaveBeenCalled())
    expect(putMock.mock.calls[0][1]).toEqual({ agent: 'gemini', mode: 'api' })
    expect(document.activeElement).toBe(within(row).getAllByRole('radio')[1])
  })
})

describe('AgentHub — Connect an agent (ADEV-416)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    capabilities.integrationMcp = true
    putMock.mockImplementation(async (_url: string, body: { agent: string; mode: string }) => ({
      json: async () => ({ modes: { ...ALL_POLLING, [body.agent]: body.mode } }),
    }))
    mockFetches(ALL_POLLING)
  })

  it('offers Connect on every Not connected row, and no transport picker or setup panel', async () => {
    render(<AgentHub />)
    await screen.findByText(`claude@${BRAND.agentEmailDomain}`)

    expect(screen.getAllByTestId('connect-agent-open')).toHaveLength(agentHubRowCount())
    fireEvent.click(await screen.findByText(`claude@${BRAND.agentEmailDomain}`))
    expect(screen.queryByRole('button', { name: /Native coding harness/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/claude mcp add/)).not.toBeInTheDocument()
  })

  it('offers "I run it", "Astrid runs it" and "Off" on the row, and asks for nothing else yet', async () => {
    render(<AgentHub />)
    const row = await rowFor('claude')

    expect(within(row).getAllByRole('radio').map(el => el.textContent)).toEqual([
      'I run it',
      `${BRAND.appName} runs it`,
      'Off',
    ])
    expect(screen.queryByTestId('connection-steps')).not.toBeInTheDocument()
    expect(screen.queryByPlaceholderText('sk-ant-...')).not.toBeInTheDocument()
  })

  it('"I run it" shows that tool\'s catalog steps, ending in Test, and stores the polling default', async () => {
    mockFetches({ ...ALL_POLLING, claude: 'api' })
    render(<AgentHub />)
    const row = await rowFor('claude')
    putMock.mockResolvedValue({ json: async () => ({ modes: ALL_POLLING }) })
    choose(row, 'I run it')
    fireEvent.click(await within(row).findByTestId('connect-agent-open'))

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
    choose(row, `${BRAND.appName} runs it`)

    expect(await screen.findByPlaceholderText('sk-ant-...')).toBeInTheDocument()
    await waitFor(() =>
      expect(putMock).toHaveBeenCalledWith('/api/v1/users/me/agent-modes', { agent: 'claude', mode: 'api' })
    )
  })

  it('"Astrid runs it" reuses a provider key that is already stored', async () => {
    mockFetches(ALL_POLLING, { claude: { hasKey: true } })
    render(<AgentHub />)
    const row = await rowFor('claude')
    choose(row, `${BRAND.appName} runs it`)

    await waitFor(() => expect(within(row).getByText('Connected')).toBeInTheDocument())
    fireEvent.click(within(row).getAllByRole('button', { name: 'Manage' })[0])
    expect(await within(row).findByPlaceholderText(/saved/i)).toBeInTheDocument()
    expect(within(row).getByText('Connected')).toBeInTheDocument()
  })

  it("saves the merged Codex row's mode against the openai mailbox", async () => {
    render(<AgentHub />)
    const row = await rowFor('codex')
    choose(row, `${BRAND.appName} runs it`)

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
    choose(row, `${BRAND.appName} runs it`)

    expect(await screen.findByRole('button', { name: /Authorize Copilot/ })).toBeInTheDocument()
    expect(screen.queryByPlaceholderText(/sk-/)).not.toBeInTheDocument()
  })
})

describe('AgentHub — Manage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    capabilities.integrationMcp = true
    putMock.mockImplementation(async (_url: string, body: { agent: string; mode: string }) => ({
      json: async () => ({ modes: { ...ALL_POLLING, [body.agent]: body.mode } }),
    }))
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

    expect(await screen.findByText(/Removed from your lists and hidden when you assign tasks/)).toBeInTheDocument()
    expect(screen.queryByText(/claude mcp add/)).not.toBeInTheDocument()
    expect(screen.queryByPlaceholderText('sk-ant-...')).not.toBeInTheDocument()
  })

  it('turns an agent off with the explicit off mode', async () => {
    mockFetches(ALL_POLLING)
    render(<AgentHub />)
    choose(await rowFor('claude'), 'Off')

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
 * is that missing join — it reads the rows and asks the real predicate, so adding
 * a harness agent to the hub fails here rather than in someone's console.
 */
describe('the hub only offers modes the server accepts (task 42349da6)', () => {
  it.each([...agentHubModeMailboxes()])('%s takes the modes its row can send', mailbox => {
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
    expect(agentHubModeMailboxes()).toContain('muse')
    expect(isModeLockedToPolling('muse')).toBe(false)
  })
})

describe('a provider key removed on a row (ADEV-1226)', () => {
  it('stays gone when an older refresh answers last', async () => {
    vi.clearAllMocks()
    capabilities.integrationMcp = true
    putMock.mockResolvedValue({ json: async () => ({}) })
    mockFetches({ ...ALL_POLLING, gemini: 'api' }, { gemini: { hasKey: true } })
    render(<AgentHub />)
    const row = await rowFor('gemini')
    const status = () => row.querySelector('[data-agent-status]')?.getAttribute('data-agent-status')
    await waitFor(() => expect(status()).toBe('connected'))
    if (!within(row).queryByRole('button', { name: 'Test' })) {
      fireEvent.click(within(row).getByText(`gemini@${BRAND.agentEmailDomain}`))
    }
    await within(row).findByRole('button', { name: 'Test' })

    // From here the test decides when each refresh of the keys answers.
    const pending: Array<(keys: Record<string, { hasKey: boolean }>) => void> = []
    const settled = global.fetch
    global.fetch = vi.fn((url: string | URL | Request) =>
      String(url).includes('ai-credentials')
        ? new Promise<Response>(resolve =>
            pending.push(keys => resolve(new Response(JSON.stringify({ keys }))))
          )
        : settled(url)
    ) as typeof fetch

    // Replace the key, then remove it before the first refresh has answered.
    fireEvent.change(row.querySelector('input[type="password"]') as HTMLInputElement, { target: { value: 'new-key' } })
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(pending).toHaveLength(1))
    const trash = row.querySelector('.lucide-trash-2, .lucide-trash2')?.closest('button') as HTMLButtonElement
    await waitFor(() => expect(trash).toBeEnabled())
    fireEvent.click(trash)
    await waitFor(() => expect(pending).toHaveLength(2))

    await act(async () => pending[1]({}))
    await waitFor(() => expect(status()).toBe('not-connected'))
    await act(async () => pending[0]({ gemini: { hasKey: true } }))

    expect(status()).toBe('not-connected')
    expect(within(row).queryByRole('button', { name: 'Test' })).toBeNull()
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

    expect(within(row).getByRole('radio', { name: `${BRAND.appName} runs it` })).toBeInTheDocument()
  })

  it('still tells a polling user their own Muse setup does the work', async () => {
    render(<AgentHub />)
    expect(await rowFor('muse')).toHaveTextContent(/Your own Muse app picks up tasks/)
  })
})
