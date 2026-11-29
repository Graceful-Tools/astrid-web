/**
 * ADEV-419: tasks left assigned to an agent whose connection was revoked are
 * counted (so the task and the agent row can flag them), never unassigned.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockPrisma } from '@/tests/setup'
import { countTasksAssignedToNotConnectedAgents } from '@/lib/ai/assignable-agents'
import { BRAND } from '@/lib/brand/config'

vi.mock('@/lib/api-key-cache', () => ({
  hasValidApiKey: vi.fn(async () => false),
}))

// ADEV-437: every harness has a live connection tagged as it; these tests are about modes.
vi.mock('@/lib/connections/list-connections', () => ({
  listConnections: vi.fn(async () => {
    const { BRAND } = await import('@/lib/brand/config')
    return ['claude', 'copilot', 'gemini', 'codex', 'muse', 'openai'].map(mailbox => ({
      kind: 'accessToken',
      status: 'active',
      actsAs: `${mailbox}@${BRAND.agentEmailDomain}`,
    }))
  }),
}))

const email = (mailbox: string) => `${mailbox}@${BRAND.agentEmailDomain}`

describe('countTasksAssignedToNotConnectedAgents (ADEV-419)', () => {
  beforeEach(() => {
    mockPrisma.user.findUnique.mockReset()
    mockPrisma.user.findMany.mockReset()
    mockPrisma.task.findMany.mockReset()
  })

  it('counts open tasks per not-connected agent, including secondary assignees', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'u1',
      mcpSettings: JSON.stringify({ agentModes: { gemini: 'off' } }),
    })
    mockPrisma.user.findMany.mockResolvedValue([{ id: 'agent-gemini', email: email('gemini') }])
    mockPrisma.task.findMany.mockResolvedValue([
      { assigneeId: 'agent-gemini', assigneeIds: [] },
      { assigneeId: 'someone', assigneeIds: ['agent-gemini'] },
    ])

    expect(await countTasksAssignedToNotConnectedAgents('u1')).toEqual({ [email('gemini')]: 2 })
    const where = mockPrisma.task.findMany.mock.calls[0][0].where
    expect(where.completed).toBe(false)
  })

  it('does not query tasks when every agent is connected', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', mcpSettings: null })

    expect(await countTasksAssignedToNotConnectedAgents('u1')).toEqual({})
    expect(mockPrisma.task.findMany).not.toHaveBeenCalled()
  })
})
