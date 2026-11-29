/**
 * ADEV-437: Claude showed "Not connected" while its harness was working tasks.
 * The harness signs in as the user (an untagged OAuth client), so no connection
 * is filed on the Claude row. A live connection that has actually worked as the
 * agent recently must read Connected, in settings, the pickers and the assign API.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockPrisma } from '@/tests/setup'
import { agentRowStatus } from '@/lib/connections/agent-row-connections'
import { getNotConnectedAgentEmails } from '@/lib/ai/assignable-agents'
import { BRAND } from '@/lib/brand/config'

vi.mock('@/lib/api-key-cache', () => ({ hasValidApiKey: vi.fn(async () => false) }))
const listConnections = vi.fn()
vi.mock('@/lib/connections/list-connections', () => ({
  listConnections: (...args: unknown[]) => listConnections(...args),
}))

const now = new Date('2026-11-29T12:00:00.000Z')
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString()
const email = (mailbox: string) => `${mailbox}@${BRAND.agentEmailDomain}`

/** How recent work must be to count as a live connection: 14 days (astrid-core, ADEV-441). */
const AGENT_WORKED_WINDOW_MS = 14 * 24 * 60 * 60 * 1000

// The one rule is astrid-core's `agentRowStatus` since ADEV-441; the settings row asks it.
describe('the Connected rule (ADEV-437)', () => {
  const base = {
    mode: 'polling' as const,
    credentialConfigured: false,
    attached: [] as Array<{ status: 'active'; lastUsedAt: string | null }>,
    webhookActive: false,
    lastWorkedAt: null as string | null,
    now,
  }

  it('reads Connected when the agent worked recently with no connection filed on its row', () => {
    expect(agentRowStatus({ ...base, lastWorkedAt: ago(60_000) }).connected).toBe(true)
  })

  it('reads Not connected when the last work is older than the window', () => {
    expect(agentRowStatus({ ...base, lastWorkedAt: ago(AGENT_WORKED_WINDOW_MS + 1000) }).connected).toBe(false)
  })

  it('stays Not connected with neither a connection nor evidence', () => {
    expect(agentRowStatus(base).connected).toBe(false)
  })

  it('Off is never connected, whatever evidence exists', () => {
    expect(
      agentRowStatus({
        ...base,
        mode: 'off',
        lastWorkedAt: ago(1000),
        attached: [{ status: 'active', lastUsedAt: ago(1000) }],
      }).connected
    ).toBe(false)
  })

  it('the settings row uses the same answer and reports last seen from the evidence', () => {
    const status = agentRowStatus({
      mode: 'polling',
      credentialConfigured: false,
      attached: [],
      webhookActive: false,
      lastWorkedAt: ago(60_000),
      now,
    })
    expect(status.connected).toBe(true)
    expect(status.lastSeen).toBe(ago(60_000))
  })
})

describe('getNotConnectedAgentEmails for polling agents (ADEV-437)', () => {
  beforeEach(() => {
    mockPrisma.user.findUnique.mockReset()
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', mcpSettings: null })
    listConnections.mockReset()
    listConnections.mockResolvedValue([])
    mockPrisma.agentListPresence.findMany.mockReset()
  })

  it('a polling agent with an untagged connection and recent queue reads is connected', async () => {
    mockPrisma.agentListPresence.findMany.mockResolvedValue([
      { lastQueueCheckAt: new Date(Date.now() - 60_000), lastHeartbeatAt: null, agent: { email: email('claude') } },
    ])
    listConnections.mockResolvedValue([{ kind: 'oauthClient', status: 'active', actsAs: null }])
    expect(await getNotConnectedAgentEmails('u1')).not.toContain(email('claude'))
  })

  it('a polling agent nobody has worked as is not connected', async () => {
    mockPrisma.agentListPresence.findMany.mockResolvedValue([])
    expect(await getNotConnectedAgentEmails('u1')).toContain(email('claude'))
  })

  it('a connection tagged with the agent mailbox is enough', async () => {
    mockPrisma.agentListPresence.findMany.mockResolvedValue([])
    listConnections.mockResolvedValue([{ kind: 'accessToken', status: 'active', actsAs: email('claude') }])
    expect(await getNotConnectedAgentEmails('u1')).not.toContain(email('claude'))
  })
})
