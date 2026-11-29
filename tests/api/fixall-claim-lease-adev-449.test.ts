/**
 * ADEV-449: a device-loop claim (/claim-fixall) carries a lease the run renews, so a killed run's
 * task returns to Ready by lease expiry instead of waiting out the 180-minute idle sweep.
 */
import { describe, expect, it } from 'vitest'
import { buildFixallClaimData, parseFixallClaimRequest } from '@/lib/fixall-claim'
import { claimLeaseExpiry, decideExpiredLease, isClaimLeaseExpired } from '@/lib/agent-task-claim'

const NOW = new Date('2026-11-29T10:00:00.000Z')

describe('claim-fixall lease (ADEV-449)', () => {
  it('a leased ready claim writes the same lease fields as POST /claim', () => {
    const claim = parseFixallClaimRequest({ action: 'ready', agent: 'claude', lease: true })
    expect(buildFixallClaimData({ agentId: 'agent-1', claim, now: NOW })).toEqual({
      assigneeId: 'agent-1', statusRole: 'doing',
      claimLeaseExpiresAt: claimLeaseExpiry(NOW), claimHeartbeatAt: NOW, claimHolderId: 'agent-1',
    })
  })

  it('a claim without `lease` is exactly as before, with no lease', () => {
    const claim = parseFixallClaimRequest({ action: 'ready', agent: 'claude' })
    expect(buildFixallClaimData({ agentId: 'agent-1', claim, now: NOW })).toEqual({ assigneeId: 'agent-1', statusRole: 'doing' })
  })

  it('a pause never carries a lease', () => {
    const claim = parseFixallClaimRequest({
      action: 'pause', agent: 'claude', lease: true, listId: 'a623f322-4c3c-49b5-8a94-d2d9f00c82ba',
      taskVersion: NOW.toISOString(), commentWatermark: NOW.toISOString(),
    })
    expect(buildFixallClaimData({ agentId: 'agent-1', claim, now: NOW })).toEqual({ assigneeId: 'agent-1', statusRole: null })
  })

  it('refuses a non-boolean lease', () => {
    expect(() => parseFixallClaimRequest({ action: 'ready', agent: 'claude', lease: 'yes' })).toThrow(/lease/)
  })

  it('a killed run (no heartbeat) is released when the lease runs out', () => {
    const data = buildFixallClaimData({
      agentId: 'agent-1', claim: parseFixallClaimRequest({ action: 'ready', agent: 'claude', lease: true }), now: NOW,
    })
    const afterLease = new Date(data.claimLeaseExpiresAt!.getTime() + 1)
    expect(isClaimLeaseExpired({ claimLeaseExpiresAt: data.claimLeaseExpiresAt! }, afterLease)).toBe(true)
    expect(decideExpiredLease({
      statusRole: 'doing', completed: false, assigneeId: 'agent-1', assigneeIds: ['agent-1'],
      claimHolderId: data.claimHolderId!, enrolled: false,
    }).kind).toBe('release')
  })
})
