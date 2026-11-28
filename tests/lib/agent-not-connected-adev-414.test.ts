/**
 * ADEV-414: an agent is a mailbox plus one connection. An agent with no
 * connection (mode Off, or Astrid-runs-it with no provider key) must not look
 * assignable: the picker shows it as "Connect to use", and the assign API
 * refuses it rather than leaving a task nobody will ever collect.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockPrisma } from '@/tests/setup'
import { getNotConnectedAgentEmails } from '@/lib/ai/assignable-agents'
import { BRAND } from '@/lib/brand/config'

vi.mock('@/lib/api-key-cache', () => ({
  hasValidApiKey: vi.fn(async () => false),
}))

const email = (mailbox: string) => `${mailbox}@${BRAND.agentEmailDomain}`

describe('getNotConnectedAgentEmails (ADEV-414)', () => {
  beforeEach(() => {
    mockPrisma.user.findUnique.mockReset()
  })

  it('names an agent the user turned Off, so the picker can say "Connect to use"', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'u1',
      mcpSettings: JSON.stringify({ agentModes: { gemini: 'off' } }),
    })

    const notConnected = await getNotConnectedAgentEmails('u1')

    expect(notConnected).toContain(email('gemini'))
    expect(notConnected).not.toContain(email('claude'))
  })

  it('names an Astrid-runs-it agent that has no provider key', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'u1',
      mcpSettings: JSON.stringify({ agentModes: { claude: 'api' } }),
    })

    expect(await getNotConnectedAgentEmails('u1')).toContain(email('claude'))
  })

  it('lists nothing for a user whose agents are all polling', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', mcpSettings: null })

    expect(await getNotConnectedAgentEmails('u1')).toEqual([])
  })

  it('does not name the codex/openai identity the chosen mode does not use', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', mcpSettings: null })

    expect(await getNotConnectedAgentEmails('u1')).not.toContain(email('openai'))
  })
})
