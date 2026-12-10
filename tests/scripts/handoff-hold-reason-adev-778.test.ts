import { describe, expect, it } from 'vitest'
import { cloudHandoffHoldReason } from '@/scripts/lib/cloud-handoff'
import { landablePullRequests } from '@/scripts/lib/land-and-deploy'

// ADEV-778: a PR held for its handoff marker said only "absent, stale, or no longer eligible".
const head = 'ed6587fe' + '1'.repeat(32)
const marked = (marker: string) => [{ authorId: 'claude-id', content: `Done\nAWAITING-DEPLOY: ${marker}`, createdAt: '2026-12-09T10:00:00Z' }]

describe('ADEV-778: the handoff hold names its real reason', () => {
  it('names a short marker sha that does not name the head', () => {
    expect(cloudHandoffHoldReason({ headSha: head, comments: marked('abcdef12') })).toBe('marker sha is short: abcdef12')
  })
  it('names a full marker sha for another commit', () => {
    expect(cloudHandoffHoldReason({ headSha: head, comments: marked('b'.repeat(40)) })).toMatch(/names another commit/)
  })
  it('names a missing marker', () => {
    expect(cloudHandoffHoldReason({ headSha: head, comments: [] })).toMatch(/no AWAITING-DEPLOY marker/)
  })
  it('has no marker complaint when the marker names the head', () => {
    expect(cloudHandoffHoldReason({ headSha: head, comments: marked('ed6587fe') })).toBeNull()
  })
  it('the landing skip line carries the reason', () => {
    const pr = { number: 1, headRefName: 'agent/claude-code/ADEV-747-x', cloudHandoffValid: false,
      cloudHandoffWhy: 'marker sha is short: abcdef12' } as never
    expect(landablePullRequests([pr]).skipped[0].why).toContain('marker sha is short: abcdef12')
  })
})
