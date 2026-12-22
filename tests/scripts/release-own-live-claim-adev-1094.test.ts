/**
 * ADEV-1094 — a crashed cloud run never released its own claim.
 *
 * 2026-12-20: both workers of run 50666395628 died installing Chromium. "Release unfinished
 * claims" ran and printed "ADEV-1017 kept — its claim lease is live": the live lease was the
 * dying worker's own, so the task sat in Doing until the lease lapsed 15 minutes later.
 * A live lease still protects another session's claim (ADEV-26); only this run's own is released.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { isOwnLiveClaim, keepsLiveClaim, type DoingTask } from '@/scripts/lib/doing-release'

const leased = (session: string | null): DoingTask => ({
  id: 't1',
  identifier: 'ADEV-1017',
  statusRole: 'doing',
  claimHolderId: 'ai-agent-claude',
  claimLeaseExpiresAt: '2026-12-20T19:14:25Z',
  working: session === null ? undefined : { session },
})

describe('ADEV-1094: a run releases its own claim even while the lease is live', () => {
  let now: Date
  beforeAll(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-20T19:00:00Z'))
    now = new Date()
  })
  afterAll(() => vi.useRealTimers())
  const own = 'run 50666395628 · slot 2'

  it('ADEV-1094: the run that took the claim recognises it as its own', () => {
    expect(isOwnLiveClaim(leased(own), own)).toBe(true)
  })

  it('ADEV-1094: another slot, another run, or no session is not this run\'s claim', () => {
    expect(isOwnLiveClaim(leased('run 50666395628 · slot 3'), own)).toBe(false)
    expect(isOwnLiveClaim(leased('run 1 · slot 2'), own)).toBe(false)
    expect(isOwnLiveClaim(leased(null), own)).toBe(false)
    expect(isOwnLiveClaim(leased(own), null)).toBe(false)
  })

  it('ADEV-1094: a local "pid N" label is never ownership, another machine may use it', () => {
    expect(isOwnLiveClaim(leased('pid 811'), 'pid 811')).toBe(false)
  })

  it('ADEV-1094: the end-of-run release does not keep its own live claim', () => {
    expect(keepsLiveClaim(leased(own), now, { mode: 'claims', ownSession: own })).toBe(false)
  })

  it('ADEV-26 still holds: another session\'s live claim is kept, and the stale sweep keeps every live lease', () => {
    expect(keepsLiveClaim(leased('run 50666395628 · slot 3'), now, { mode: 'claims', ownSession: own })).toBe(true)
    expect(keepsLiveClaim(leased(own), now, { mode: 'stale', ownSession: own })).toBe(true)
    expect(keepsLiveClaim(leased(null), now, { mode: 'claims', ownSession: own })).toBe(true)
  })
})
