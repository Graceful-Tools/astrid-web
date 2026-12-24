/**
 * The available-agents list must offer what can WORK, not what the server can
 * bill (task 9dbe0b17).
 *
 * The route gated every built-in agent on hasValidApiKey alone — the world
 * before execution modes. A keyless claude@ set to polling is a fully working
 * agent (the user's own harness runs the queue) and one set to webhook is run
 * by the user's own server, yet neither ever appeared. Conversely an agent
 * turned "off" kept appearing as long as its key survived — and the key
 * surviving is exactly what makes "off" a one-click return.
 *
 * Offered = polling ∪ webhook ∪ (api WITH key) − off.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { row, rows } from '../fixtures/prisma-rows'
import { NextRequest } from 'next/server'

// The agent addresses below sit inside a vi.mock factory, hoisted above the
// imports, so a plain `import { BRAND }` is still in its temporal dead zone when
// it runs. vi.hoisted evaluates in the hoisted block itself (AWTD-867).
const { BRAND } = await vi.hoisted(async () => await import('@/lib/brand/config'))

vi.mock('@/lib/api-auth-wrapper', () => ({
  withAuth: (_opts: unknown, handler: (...args: unknown[]) => unknown) =>
    (req: NextRequest, ctx: unknown) =>
      handler(req, { userId: 'user-1', scopes: ['user:read'], source: 'oauth' }, ctx),
}))

const hasValidApiKey = vi.hoisted(() =>
  vi.fn(async (_userId: string, _service: string) => false),
)
vi.mock('@/lib/api-key-cache', () => ({ hasValidApiKey }))

const getAgentExecutionModes = vi.hoisted(() => vi.fn(async () => ({}) as Record<string, string>))
vi.mock('@/lib/ai/agent-execution-mode', async () => {
  const actual = await vi.importActual<typeof import('@/lib/ai/agent-execution-mode')>(
    '@/lib/ai/agent-execution-mode'
  )
  return { ...actual, getAgentExecutionModes }
})

vi.mock('@/lib/ai/ensure-agent-user', () => ({
  ensureAgentUser: vi.fn(async (email: string) => ({ id: `uid-${email}` })),
}))
vi.mock('@/lib/astrid-agent', () => ({
  ensureAstridAgent: vi.fn(async () => ({ id: 'uid-astrid', image: null })),
  ASTRID_EMAIL: `astrid@${BRAND.agentEmailDomain}`,
  ASTRID_NAME: 'Astrid',
}))
vi.mock('@/lib/prisma', () => ({
  prisma: { user: { findMany: vi.fn(async () => []) } },
}))

import { GET } from '@/app/api/v1/users/me/available-agents/route'

const emailsOf = async (query = '') => {
  const response = await GET(
    new NextRequest(`http://localhost/api/v1/users/me/available-agents${query}`),
    undefined as never
  )
  const body = await response.json()
  return (body.agents as Array<{ email: string }>).map(a => a.email)
}

beforeEach(() => {
  vi.clearAllMocks()
  hasValidApiKey.mockResolvedValue(false)
  getAgentExecutionModes.mockResolvedValue(row({}))
})

describe('available-agents by execution mode (task 9dbe0b17)', () => {
  it('offers a keyless agent whose mode is polling', async () => {
    getAgentExecutionModes.mockResolvedValue(row({ claude: 'polling' }))

    const emails = await emailsOf()
    expect(emails).toContain(`claude@${BRAND.agentEmailDomain}`)
  })

  it('offers a keyless agent whose mode is webhook', async () => {
    getAgentExecutionModes.mockResolvedValue(row({ claude: 'webhook' }))

    const emails = await emailsOf()
    expect(emails).toContain(`claude@${BRAND.agentEmailDomain}`)
  })

  it('hides an off agent even when its key is still saved', async () => {
    hasValidApiKey.mockImplementation(async (_userId: string, service: string) => service === 'claude')
    getAgentExecutionModes.mockResolvedValue(row({ claude: 'off' }))

    const emails = await emailsOf()
    expect(emails).not.toContain(`claude@${BRAND.agentEmailDomain}`)
  })

  it('still requires the key for api mode', async () => {
    getAgentExecutionModes.mockResolvedValue(row({ claude: 'api' }))

    const emails = await emailsOf()
    expect(emails).not.toContain(`claude@${BRAND.agentEmailDomain}`)
  })

  it('keyed api-mode agents keep appearing, with Astrid first', async () => {
    hasValidApiKey.mockImplementation(async (_userId: string, service: string) => service === 'claude')
    getAgentExecutionModes.mockResolvedValue(row({ claude: 'api' }))

    const emails = await emailsOf()
    expect(emails[0]).toBe(`astrid@${BRAND.agentEmailDomain}`)
    expect(emails).toContain(`claude@${BRAND.agentEmailDomain}`)
  })
})

describe('serverRun filter — models that can power Astrid (Jon, 2026-09-05)', () => {
  // Astrid executes server-side, so "the model that powers Astrid" must be
  // connected with an API. A polling or webhook agent is a fine ASSIGNEE (the
  // user's own runtime does the work) but Astrid cannot call it as a model.

  it('excludes a keyless polling agent even though it is assignable', async () => {
    getAgentExecutionModes.mockResolvedValue(row({ claude: 'polling' }))

    expect(await emailsOf()).toContain(`claude@${BRAND.agentEmailDomain}`)
    expect(await emailsOf('?serverRun=true')).not.toContain(`claude@${BRAND.agentEmailDomain}`)
  })

  it('excludes a webhook agent — the runtime is user-operated, not a model API', async () => {
    getAgentExecutionModes.mockResolvedValue(row({ gemini: 'webhook' }))

    expect(await emailsOf('?serverRun=true')).not.toContain(`gemini@${BRAND.agentEmailDomain}`)
  })

  it('includes an api-mode agent with a valid key', async () => {
    hasValidApiKey.mockImplementation(async (_userId: string, service: string) => service === 'claude')
    getAgentExecutionModes.mockResolvedValue(row({ claude: 'api' }))

    const emails = await emailsOf('?serverRun=true')
    expect(emails).toContain(`claude@${BRAND.agentEmailDomain}`)
    expect(emails[0]).toBe(`astrid@${BRAND.agentEmailDomain}`)
  })

  it('keeps registered Custom Agents — they bring their own runtime', async () => {
    hasValidApiKey.mockImplementation(async (_userId: string, service: string) => service === 'openclaw')
    const { prisma } = await import('@/lib/prisma')
    vi.mocked(prisma.user.findMany).mockResolvedValue(rows([
      { id: 'uid-worker', name: 'Buddy', email: `buddy.oc@${BRAND.agentEmailDomain}`, image: null,
        aiAgentConfig: JSON.stringify({ registeredBy: 'user-1' }) },
    ]))

    expect(await emailsOf('?serverRun=true')).toContain(`buddy.oc@${BRAND.agentEmailDomain}`)
  })
})
