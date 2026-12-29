/**
 * ADEV-1478: eleven parallel assignments to a working agent were refused as "not connected".
 * A failed read of the user's connections or work evidence was swallowed into "no connections",
 * so "couldn't check" and "not connected" gave the same answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPrisma } from '@/tests/setup'
import { BRAND } from '@/lib/brand/config'

const listConnections = vi.hoisted(() => vi.fn())
const hasValidApiKey = vi.hoisted(() => vi.fn())
const logError = vi.hoisted(() => vi.fn())
vi.mock('@/lib/connections/list-connections', () => ({ listConnections }))
vi.mock('@/lib/api-key-cache', () => ({ hasValidApiKey }))
vi.mock('@/lib/logger', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/logger')>()
  return {
    ...actual,
    createLogger: (name: string) => Object.assign(Object.create(actual.createLogger(name)), { error: logError }),
  }
})

import { AgentConnectionUnknownError } from '@/lib/ai/agent-connection-unknown'
import { findNotConnectedAgentAssignees, getNotConnectedAgentEmails } from '@/lib/ai/assignable-agents'

const email = (mailbox: string) => `${mailbox}@${BRAND.agentEmailDomain}`
const CLAUDE = { id: 'agent-claude', name: 'Claude', email: email('claude') }
const GEMINI = { id: 'agent-gemini', name: 'Gemini', email: email('gemini') }
const down = () => Promise.reject(new Error('timeout exceeded when trying to connect'))
const connectedAs = (mailbox: string) => ({ kind: 'accessToken', status: 'active', actsAs: email(mailbox) })
const workedNow = (mailbox: string) => ({
  lastQueueCheckAt: new Date(), lastHeartbeatAt: null, agent: { email: email(mailbox) },
})

const settings = (agentModes: Record<string, string>) =>
  mockPrisma.user.findUnique.mockResolvedValue({ id: 'u', mcpSettings: JSON.stringify({ agentModes }) })
const presence = () => mockPrisma.agentListPresence.findMany

/** A user of their own per test: the pickers remember each user's last answer. */
let user = ''
let count = 0

beforeEach(() => {
  user = `user-${count++}`
  logError.mockReset()
  hasValidApiKey.mockReset().mockResolvedValue(false)
  listConnections.mockReset().mockResolvedValue([])
  presence().mockReset()
  presence().mockResolvedValue([])
  mockPrisma.user.findUnique.mockReset()
  settings({})
  mockPrisma.user.findMany.mockReset()
  mockPrisma.user.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
    [CLAUDE, GEMINI].filter(agent => where.id.in.includes(agent.id)))
})

describe('assigning when the connections cannot be read (ADEV-1478)', () => {
  it.each([
    ['connections', () => listConnections.mockImplementation(down)],
    ['work evidence', () => presence().mockImplementation(down)],
    ['saved modes', () => mockPrisma.user.findUnique.mockImplementation(down)],
  ])('a failed read of the %s is "could not check", never "not connected", and is logged', async (_what, fail) => {
    fail()
    await expect(findNotConnectedAgentAssignees(user, [CLAUDE.id])).rejects.toBeInstanceOf(AgentConnectionUnknownError)
    expect(logError).toHaveBeenCalled()
  })

  it('a failed key read does not refuse an agent Astrid runs as not connected', async () => {
    settings({ claude: 'api' })
    hasValidApiKey.mockImplementation(down)
    await expect(findNotConnectedAgentAssignees(user, [CLAUDE.id])).rejects.toBeInstanceOf(AgentConnectionUnknownError)
  })

  it('one failed read does not matter when the other shows the agent is connected', async () => {
    listConnections.mockImplementation(down)
    presence().mockResolvedValue([workedNow('claude')])
    expect(await findNotConnectedAgentAssignees(user, [CLAUDE.id])).toEqual([])
  })

  it('still refuses an agent that is not connected', async () => {
    expect(await findNotConnectedAgentAssignees(user, [CLAUDE.id])).toEqual([{ ...CLAUDE, reason: 'notConnected' }])
  })

  it('still refuses an Off agent when the connections cannot be read: they could not change the answer', async () => {
    settings({ gemini: 'off' })
    listConnections.mockImplementation(down)
    expect(await findNotConnectedAgentAssignees(user, [GEMINI.id])).toEqual([{ ...GEMINI, reason: 'off' }])
  })
})

describe('pickers when the connections cannot be read (ADEV-1478)', () => {
  it('keep the last known state of each agent', async () => {
    listConnections.mockResolvedValue([connectedAs('claude')])
    const before = await getNotConnectedAgentEmails(user)
    expect(before).toContain(GEMINI.email)
    expect(before).not.toContain(CLAUDE.email)

    listConnections.mockImplementation(down)
    expect(await getNotConnectedAgentEmails(user)).toEqual(before)
  })

  it('do not say "Connect to use" when nothing is known yet', async () => {
    listConnections.mockImplementation(down)
    expect(await getNotConnectedAgentEmails(user)).not.toContain(CLAUDE.email)
  })
})
