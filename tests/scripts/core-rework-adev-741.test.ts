/**
 * ADEV-741: core#224, #229 and #231 went DIRTY after core#222 merged and their tasks sat in Doing for
 * eight hours, because only an AWAITING-DEPLOY handoff was ever sent back. A live core handoff
 * (AWAITING-MERGE) whose PR conflicts, or whose checks finished red, goes back to its agent too.
 */
import { describe, it, expect } from 'vitest'
import { coreReworkReason, reworkComment, neverStarted, REWORK_MARKER, type ReworkCandidate } from '@/scripts/lib/pr-rework'
import { isAwaitingMerge } from '@/scripts/lib/doing-release'
import { latestHandoff } from '@/scripts/lib/core-handoff'

const HEAD = 'c0ffee12'.padEnd(40, '0')
const live = { valid: true, current: true }

function pr(overrides: Partial<ReworkCandidate> = {}): ReworkCandidate {
  return {
    number: 224,
    headRefName: 'agent/claude-code/ADEV-696-contracts',
    headRefOid: HEAD,
    isDraft: false,
    mergeable: 'MERGEABLE',
    checks: [{ name: 'test', bucket: 'pass' }],
    ...overrides,
  }
}

describe('coreReworkReason (ADEV-741)', () => {
  it('sends back a live core handoff whose PR is CONFLICTING', () => {
    expect(coreReworkReason(pr({ mergeable: 'CONFLICTING' }), live)).toBe('it conflicts with main')
  })

  it('does not send back one that is merely BLOCKED on CI still running', () => {
    expect(coreReworkReason(pr({ mergeable: 'MERGEABLE', checks: [{ name: 'test', bucket: 'pending' }] }), live)).toBeNull()
  })

  it('sends back one whose checks finished red', () => {
    expect(coreReworkReason(pr({ checks: [{ name: 'test', bucket: 'fail' }] }), live)).toBe('its checks finished red (test)')
  })

  it('leaves out a required job cancelled with no runner', () => {
    expect(coreReworkReason(pr({ checks: [{ name: 'test', bucket: 'cancel', unacquired: true }] }), live)).toBeNull()
    expect(coreReworkReason(pr({ checks: [{ name: 'test', bucket: 'cancel' }] }), live)).toBe('its checks finished red (test)')
  })

  it('leaves alone a handoff that is not live: not the branch agent\'s, or already being reworked', () => {
    expect(coreReworkReason(pr({ mergeable: 'CONFLICTING' }), { valid: false, current: true })).toBeNull()
    expect(coreReworkReason(pr({ mergeable: 'CONFLICTING' }), { valid: true, current: false })).toBeNull()
  })
})

describe('neverStarted (ADEV-741)', () => {
  it('reads an empty or zero start time as no runner', () => {
    expect(neverStarted(null)).toBe(true)
    expect(neverStarted('0001-01-01T00:00:00Z')).toBe(true)
    expect(neverStarted('2026-12-09T01:02:03Z')).toBe(false)
  })
})

describe('reworkComment for a core PR (ADEV-741)', () => {
  const text = reworkComment({ number: 224, branch: 'agent/claude-code/ADEV-696-contracts', headSha: HEAD, reason: 'it conflicts with main', repo: 'Graceful-Tools/astrid-core' })
  const marker = { content: `Done.\n\nAWAITING-MERGE: Graceful-Tools/astrid-core#224 ${HEAD}`, createdAt: '2026-12-08T20:00:00.000Z' }

  it('names the repo, PR, branch, head and reason', () => {
    expect(text.startsWith(REWORK_MARKER)).toBe(true)
    expect(text).toContain('Graceful-Tools/astrid-core#224')
    expect(text).toContain('agent/claude-code/ADEV-696-contracts')
    expect(text).toContain(HEAD.slice(0, 8))
    expect(text).toContain('it conflicts with main')
  })

  it('supersedes the AWAITING-MERGE marker and does not itself read as one', () => {
    const comments = [marker, { content: text, createdAt: '2026-12-09T04:00:00.000Z' }]
    expect(isAwaitingMerge([marker])).toBe(true)
    expect(isAwaitingMerge(comments)).toBe(false)
    expect(latestHandoff(comments)).toMatchObject({ kind: 'merge', sha: HEAD })
  })
})
