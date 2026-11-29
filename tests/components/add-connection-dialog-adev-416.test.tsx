/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-416: Add a connection. A flat, searchable list from the catalog plus
 * "Something else"; inbound tools then ask "works as me or as an agent"; a
 * tool's direct link opens its steps.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { AddConnectionDialog } from '@/components/Settings/ConnectionFlows'
import { BRAND } from '@/lib/brand/config'

vi.mock('@/lib/brand/capabilities', async importOriginal => {
  const original = await importOriginal<typeof import('@/lib/brand/capabilities')>()
  return {
    ...original,
    CAPABILITIES: {
      ...original.CAPABILITIES,
      integrationMcp: true,
      integrationChatGptActions: true,
      integrationCustomAgents: true,
      githubConnection: true,
    },
  }
})
vi.mock('@/components/webhook-settings-manager', () => ({
  WebhookSettingsManager: () => <div data-testid="webhook-manager" />,
}))
vi.mock('@/components/custom-agent-manager', () => ({
  CustomAgentManager: () => <div data-testid="custom-agent-manager" />,
}))

const apiPostMock = vi.fn()
vi.mock('@/lib/api', () => ({
  apiGet: async () => new Response(JSON.stringify({ keys: {} })),
  apiPost: (...args: unknown[]) => apiPostMock(...args),
  apiPut: vi.fn(),
  apiCall: vi.fn(),
}))

function open(props: Partial<React.ComponentProps<typeof AddConnectionDialog>> = {}) {
  const onChanged = vi.fn()
  const onOpenChange = vi.fn()
  render(
    <AddConnectionDialog
      open
      onOpenChange={onOpenChange}
      direction="inbound"
      onChanged={onChanged}
      {...props}
    />
  )
  return { onChanged, onOpenChange }
}

describe('Add a connection (ADEV-416)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiPostMock.mockResolvedValue(
      new Response(JSON.stringify({ client: { clientId: 'id_123', clientSecret: 'secret_456' } }))
    )
  })

  it('lists tool names flat, with "Something else" last and no hand-made OAuth form', () => {
    open()
    const picker = screen.getByTestId('connection-picker')
    expect(within(picker).getByTestId('connection-picker-claude-code')).toBeInTheDocument()
    expect(within(picker).getByTestId('connection-picker-github-actions')).toBeInTheDocument()
    expect(within(picker).getByTestId('connection-picker-something-else')).toBeInTheDocument()
    // A script, a server, a custom agent or your own app are behind "Something else".
    expect(within(picker).queryByTestId('connection-picker-webhook-server')).not.toBeInTheDocument()
    expect(within(picker).queryByTestId('connection-picker-oauth-app')).not.toBeInTheDocument()
  })

  it('narrows the list as the user types', () => {
    open()
    fireEvent.change(screen.getByPlaceholderText('Search tools'), { target: { value: 'cursor' } })
    expect(screen.getByTestId('connection-picker-cursor')).toBeInTheDocument()
    expect(screen.queryByTestId('connection-picker-claude-code')).not.toBeInTheDocument()
  })

  it('asks "works as me or as an agent" for a tool that can be either, then files it on the agent', () => {
    open()
    fireEvent.click(screen.getByTestId('connection-picker-claude-code'))

    expect(screen.getByTestId('works-as-me')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('works-as-agent-claude'))

    expect(screen.getByTestId('connection-steps')).toBeInTheDocument()
    expect(screen.getByTestId('connection-snippet-claude-code')).toBeInTheDocument()
    expect(screen.getByTestId('connection-works-as')).toHaveTextContent(`Works as claude@${BRAND.agentEmailDomain}`)
  })

  it('skips the question for a tool that only works as the user', () => {
    open()
    fireEvent.click(screen.getByTestId('connection-picker-something-else'))
    fireEvent.click(screen.getByTestId('connection-picker-rest-api'))

    expect(screen.queryByTestId('works-as-me')).not.toBeInTheDocument()
    expect(screen.getByTestId('connection-steps')).toBeInTheDocument()
  })

  it('makes an access key with one click and shows the snippet', async () => {
    open()
    fireEvent.click(screen.getByTestId('connection-picker-github-actions'))
    // GitHub Actions works only as an agent, and more than one is possible.
    fireEvent.click(screen.getByTestId('works-as-agent-claude'))

    fireEvent.click(await screen.findByRole('button', { name: /create/i }))

    expect(await screen.findByText('id_123')).toBeInTheDocument()
    expect(apiPostMock).toHaveBeenCalledWith('/api/v1/oauth/clients', { preset: 'githubActions', agent: 'claude' })
    expect(screen.getByTestId('connection-snippet-github-actions')).toHaveTextContent('ASTRID_CLIENT_ID')
  })

  it('refreshes the page lists once a key exists', async () => {
    const { onChanged } = open({ initialEntryId: 'rest-api' })
    fireEvent.click(await screen.findByRole('button', { name: /create/i }))
    await screen.findByText('id_123')
    expect(onChanged).toHaveBeenCalled()
  })

  it('opens straight on a tool\'s steps from its direct link', () => {
    open({ initialEntryId: 'gemini-cli' })
    // Gemini CLI works as the user or as gemini@: still asks first.
    expect(screen.getByTestId('works-as-agent-gemini')).toBeInTheDocument()
    expect(screen.queryByTestId('connection-picker')).not.toBeInTheDocument()
  })

  it('under "Astrid can access" lists services and provider keys, not inbound tools', () => {
    open({ direction: 'outbound' })
    expect(screen.getByTestId('connection-picker-github')).toBeInTheDocument()
    expect(screen.getByTestId('connection-picker-provider-claude')).toBeInTheDocument()
    expect(screen.queryByTestId('connection-picker-claude-code')).not.toBeInTheDocument()
    expect(screen.queryByTestId('connection-picker-something-else')).not.toBeInTheDocument()
  })

  it('takes a provider key inline without leaving the page', async () => {
    open({ direction: 'outbound' })
    fireEvent.click(screen.getByTestId('connection-picker-provider-claude'))
    expect(await screen.findByPlaceholderText('sk-ant-...')).toBeInTheDocument()
  })

  it('hands the OAuth app form to the page from "Something else"', () => {
    const onOpenOAuthApp = vi.fn()
    const { onOpenChange } = open({ onOpenOAuthApp })
    fireEvent.click(screen.getByTestId('connection-picker-something-else'))
    fireEvent.click(screen.getByTestId('connection-picker-oauth-app'))
    expect(onOpenOAuthApp).toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
