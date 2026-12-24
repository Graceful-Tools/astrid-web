/** ADEV-1184: turning an agent off removes it from lists the user owns. */
import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({ prisma: { listMember: { deleteMany: vi.fn(async () => ({ count: 2 })) } } }))

import { prisma } from '@/lib/prisma'
import { removeAgentFromOwnedLists } from '@/lib/ai/agent-list-membership'
import { agentEmail } from '@/lib/brand/agent-emails'

describe('removeAgentFromOwnedLists (ADEV-1184)', () => {
  it('deletes the agent only from lists the user owns', async () => {
    expect(await removeAgentFromOwnedLists('u1', 'claude')).toBe(2)
    expect(prisma.listMember.deleteMany).toHaveBeenCalledWith({
      where: { list: { ownerId: 'u1' }, user: { isAIAgent: true, email: { in: [agentEmail('claude')] } } },
    })
  })
  it('treats codex and openai as one agent', async () => {
    await removeAgentFromOwnedLists('u1', 'codex')
    expect(vi.mocked(prisma.listMember.deleteMany).mock.calls.at(-1)![0]).toMatchObject({
      where: { user: { email: { in: [agentEmail('codex'), agentEmail('openai')] } } },
    })
  })
})
