/** ADEV-1184: turning an agent off removes it from lists the user owns. */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const removeListMember = vi.hoisted(() => vi.fn())
vi.mock('@/services/list-member.service', () => ({ removeListMember }))

import { mockPrisma } from '../setup'
import { removeAgentFromOwnedLists } from '@/lib/ai/agent-list-membership'
import { agentEmail } from '@/lib/brand/agent-emails'

const owner = { id: 'u1', name: 'Ada' }
const claude = { id: 'ai-agent-claude', name: 'Claude', email: agentEmail('claude') }

describe('removeAgentFromOwnedLists (ADEV-1184)', () => {
  beforeEach(() => {
    removeListMember.mockReset()
    mockPrisma.listMember.findMany.mockReset()
  })

  it('removes the agent only from lists the user owns, as any member is removed', async () => {
    mockPrisma.listMember.findMany.mockResolvedValue([
      { user: claude, list: { id: 'l1' } },
      { user: claude, list: { id: 'l2' } },
    ] as never)
    // The second seat was already gone by the time it was reached.
    removeListMember.mockResolvedValueOnce(true).mockResolvedValueOnce(false)

    expect(await removeAgentFromOwnedLists(owner, 'claude')).toBe(1)
    expect(mockPrisma.listMember.findMany.mock.calls[0][0]).toMatchObject({
      where: { list: { ownerId: 'u1' }, user: { isAIAgent: true, email: { in: [agentEmail('claude')] } } },
    })
    expect(removeListMember.mock.calls.map(([args]) => args)).toEqual([
      { list: { id: 'l1' }, member: claude, actor: owner },
      { list: { id: 'l2' }, member: claude, actor: owner },
    ])
  })

  it('treats codex and openai as one agent', async () => {
    mockPrisma.listMember.findMany.mockResolvedValue([])
    await removeAgentFromOwnedLists(owner, 'codex')
    expect(mockPrisma.listMember.findMany.mock.calls[0][0]).toMatchObject({
      where: { user: { email: { in: [agentEmail('codex'), agentEmail('openai')] } } },
    })
  })
})
