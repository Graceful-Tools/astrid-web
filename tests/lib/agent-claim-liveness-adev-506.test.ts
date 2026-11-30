/**
 * ADEV-506: a Doing card's agent avatar is ringed while the claim lease holds, dimmed once it lapsed.
 */
import { describe, expect, it } from 'vitest'
import { agentClaimLiveness } from '@/lib/agent-claim-liveness'

const now = new Date('2026-11-30T12:00:00Z')
const agentDoing = {
  statusRole: 'doing',
  assignee: { isAIAgent: true },
  claimHeartbeatAt: '2026-11-30T11:55:00Z',
  claimLeaseExpiresAt: '2026-11-30T12:10:00Z',
}

describe('agentClaimLiveness (ADEV-506)', () => {
  it('is live while the lease has not expired', () => {
    expect(agentClaimLiveness(agentDoing, now)).toBe('live')
  })

  it('is lapsed once the lease has expired, and at the expiry instant', () => {
    expect(agentClaimLiveness({ ...agentDoing, claimLeaseExpiresAt: '2026-11-30T11:59:59Z' }, now)).toBe('lapsed')
    expect(agentClaimLiveness({ ...agentDoing, claimLeaseExpiresAt: now }, now)).toBe('lapsed')
  })

  it('does not apply outside Doing, to humans, to finished tasks, or without a lease', () => {
    expect(agentClaimLiveness({ ...agentDoing, statusRole: 'ready' }, now)).toBeNull()
    expect(agentClaimLiveness({ ...agentDoing, assignee: { isAIAgent: false } }, now)).toBeNull()
    expect(agentClaimLiveness({ ...agentDoing, completed: true }, now)).toBeNull()
    expect(agentClaimLiveness({ ...agentDoing, claimLeaseExpiresAt: null }, now)).toBeNull()
    expect(agentClaimLiveness({ ...agentDoing, claimHeartbeatAt: null }, now)).toBeNull()
  })
})
