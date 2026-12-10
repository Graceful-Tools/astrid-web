/**
 * ADEV-200: finished agent work stuck in Doing because its PR conflicted with main
 * (or went red) and the ship workflow only ever logged "held back". Such a PR now
 * goes back to its agent, and the rework comment supersedes the old marker so the
 * task is not sent back twice or treated as still awaiting its deploy.
 */
import { describe, it, expect } from 'vitest'
import { reworkReason, reworkComment, baseRedNote, REWORK_MARKER, type ReworkCandidate } from '@/scripts/lib/pr-rework'
import { isAwaitingDeploy } from '@/scripts/lib/doing-release'
import { mergeCardForHead, MERGE_APPROVAL_REQUEST } from '@/scripts/lib/cloud-handoff'

const HEAD = 'f508b649'.padEnd(40, '0')

function pr(overrides: Partial<ReworkCandidate> = {}): ReworkCandidate {
  return {
    number: 942,
    headRefName: 'agent/claude-code/ADEV-180-decisions-process',
    headRefOid: HEAD,
    isDraft: false,
    mergeable: 'MERGEABLE',
    cloudHandoffValid: true,
    handoffCurrent: true,
    checks: [{ name: 'build', bucket: 'pass' }],
    ...overrides,
  }
}

describe('reworkReason (ADEV-200)', () => {
  it('sends back a live handoff whose PR conflicts with main', () => {
    expect(reworkReason(pr({ mergeable: 'CONFLICTING' }))).toBe('it conflicts with main')
  })

  it('sends back a live handoff whose checks finished red', () => {
    expect(reworkReason(pr({ checks: [{ name: 'build', bucket: 'pass' }, { name: 'authenticated-critical', bucket: 'fail' }] })))
      .toBe('its checks finished red (authenticated-critical)')
  })

  it('waits while checks are still running, even with one already red', () => {
    expect(reworkReason(pr({ checks: [{ name: 'e2e', bucket: 'fail' }, { name: 'build', bucket: 'pending' }] }))).toBeNull()
  })

  it('leaves a green, mergeable PR to land', () => {
    expect(reworkReason(pr())).toBeNull()
  })

  it('treats UNKNOWN mergeability as a wait, not a conflict', () => {
    expect(reworkReason(pr({ mergeable: 'UNKNOWN' }))).toBeNull()
  })

  it('never sends back a PR without a live handoff: already sent back, being reworked, or not the board\'s', () => {
    expect(reworkReason(pr({ mergeable: 'CONFLICTING', cloudHandoffValid: false }))).toBeNull()
    expect(reworkReason(pr({ mergeable: 'CONFLICTING', handoffCurrent: false }))).toBeNull()
  })

  it('ignores drafts and branches that are not agent branches', () => {
    expect(reworkReason(pr({ mergeable: 'CONFLICTING', isDraft: true }))).toBeNull()
    expect(reworkReason(pr({ mergeable: 'CONFLICTING', headRefName: 'fix/ADEV-180-by-hand' }))).toBeNull()
  })
})

describe('reworkComment (ADEV-200)', () => {
  const text = reworkComment({ number: 942, branch: 'agent/claude-code/ADEV-180-decisions-process', headSha: HEAD, reason: 'it conflicts with main' })

  it('names the PR, the branch, the head and the reason', () => {
    expect(text.startsWith(REWORK_MARKER)).toBe(true)
    expect(text).toContain('PR #942')
    expect(text).toContain('agent/claude-code/ADEV-180-decisions-process')
    expect(text).toContain(HEAD.slice(0, 8))
    expect(text).toContain('it conflicts with main')
    expect(text).toContain('AWAITING-DEPLOY: <new head sha>')
  })

  it('supersedes the AWAITING-DEPLOY marker it answers', () => {
    const marker = { content: `Done.\n\nAWAITING-DEPLOY: ${HEAD}`, createdAt: '2026-11-21T23:07:49.000Z' }
    expect(isAwaitingDeploy([marker])).toBe(true)
    expect(isAwaitingDeploy([marker, { content: text, createdAt: '2026-11-22T08:00:00.000Z' }])).toBe(false)
  })

  it('is itself superseded by the fresh marker the rework run posts', () => {
    const fresh = 'a'.repeat(40)
    expect(isAwaitingDeploy([
      { content: `AWAITING-DEPLOY: ${HEAD}`, createdAt: '2026-11-21T23:07:49.000Z' },
      { content: text, createdAt: '2026-11-22T08:00:00.000Z' },
      { content: `Rebased.\n\nAWAITING-DEPLOY: ${fresh}`, createdAt: '2026-11-22T09:00:00.000Z' },
    ])).toBe(true)
  })
})

/**
 * ADEV-491: on ADEV-482 the merge card for #1149 was posted at 06:55:05 and the ship bot sent the
 * task back at 06:55:24 for the very check the card asked Jon to overrule, voiding the handoff
 * before he could answer. While a card for the current head is open or approved, the failed
 * security review alone does not send the task back. Every other red check or conflict still does.
 */
describe('a merge card holds off the rework send-back (ADEV-491)', () => {
  const review = { name: 'agent-security-review', bucket: 'fail', workflow: 'Agent Security Review' }
  const green = { name: 'build', bucket: 'pass', workflow: 'Unit Tests' }

  it('does not send back for the security review while a card for this head is open or approved', () => {
    expect(reworkReason(pr({ checks: [green, review], mergeCardForHead: true }))).toBeNull()
  })

  it('still sends back for the security review when no card names this head', () => {
    expect(reworkReason(pr({ checks: [green, review] }))).toBe('its checks finished red (agent-security-review)')
    expect(reworkReason(pr({ checks: [green, review], mergeCardForHead: false }))).toBe('its checks finished red (agent-security-review)')
  })

  it('still sends back for any other red check beside it, naming only that one', () => {
    expect(reworkReason(pr({ checks: [review, { name: 'authenticated-critical', bucket: 'fail', workflow: 'E2E Tests' }], mergeCardForHead: true })))
      .toBe('its checks finished red (authenticated-critical)')
  })

  it('only forgives the check from the Agent Security Review workflow, not a lookalike name', () => {
    expect(reworkReason(pr({ checks: [{ name: 'agent-security-review', bucket: 'fail', workflow: 'Someone Else' }], mergeCardForHead: true })))
      .toBe('its checks finished red (agent-security-review)')
  })

  it('still sends back a conflict', () => {
    expect(reworkReason(pr({ mergeable: 'CONFLICTING', checks: [review], mergeCardForHead: true }))).toBe('it conflicts with main')
  })
})

describe('mergeCardForHead (ADEV-491)', () => {
  const AGENT = 'ai-agent-claude'
  const OWNER = 'owner-1'
  const task = { assignee: { id: AGENT }, lists: [{ id: 'web-board', ownerId: OWNER }] }
  const card = (sha: string, authorId = AGENT, createdAt = '2026-11-30T06:55:05Z') => ({
    authorId, createdAt, author: { isAIAgent: authorId === AGENT },
    content: `**Decision:** let the ship bot land #1149?\n\n${MERGE_APPROVAL_REQUEST} #1149 ${sha}`,
  })
  const approval = { authorId: OWNER, createdAt: '2026-11-30T12:24:21Z', author: { isAIAgent: false }, content: '1 — Land it' }

  it('is true for an open card naming this PR and head, and for an approved one', () => {
    expect(mergeCardForHead({ prNumber: 1149, headSha: HEAD, task, comments: [card(HEAD)] })).toBe(true)
    expect(mergeCardForHead({ prNumber: 1149, headSha: HEAD, task, comments: [card(HEAD), approval] })).toBe(true)
  })

  it('is false for a card that names an older head, or whose newest card does', () => {
    const old = 'b'.repeat(40)
    expect(mergeCardForHead({ prNumber: 1149, headSha: HEAD, task, comments: [card(old)] })).toBe(false)
    expect(mergeCardForHead({ prNumber: 1149, headSha: HEAD, task, comments: [card(HEAD), card(old, AGENT, '2026-11-30T07:00:00Z')] })).toBe(false)
  })

  it('is false for a card posted by anyone but the task\'s assignee, or for another PR', () => {
    expect(mergeCardForHead({ prNumber: 1149, headSha: HEAD, task, comments: [card(HEAD, 'ai-agent-codex')] })).toBe(false)
    expect(mergeCardForHead({ prNumber: 1150, headSha: HEAD, task, comments: [card(HEAD)] })).toBe(false)
  })
})

describe('reworkReason when the check is red on the base branch (ADEV-773)', () => {
  const red = [{ name: 'build', bucket: 'pass' }, { name: 'consumer pins', bucket: 'fail' }]

  it('holds the PR instead of sending it back when the failing check is red on main too', () => {
    expect(reworkReason(pr({ checks: red, redOnBase: ['consumer pins'] }))).toBeNull()
  })

  it('still sends it back when another check is red only on the PR', () => {
    expect(reworkReason(pr({ checks: [...red, { name: 'e2e', bucket: 'fail' }], redOnBase: ['consumer pins'] })))
      .toBe('its checks finished red (e2e)')
  })

  it('never excuses the security review, even when main has a red run of that name', () => {
    const checks = [{ name: 'agent-security-review', bucket: 'fail' }]
    expect(reworkReason(pr({ checks, redOnBase: ['agent-security-review'] })))
      .toBe('its checks finished red (agent-security-review)')
    expect(baseRedNote(pr({ checks, redOnBase: ['agent-security-review'] }))).toBeNull()
  })

  it('names the check as red on main, not this PR', () => {
    expect(baseRedNote(pr({ checks: red, redOnBase: ['consumer pins'] }))).toBe('consumer pins red on main, not this PR')
    expect(baseRedNote(pr({ checks: red }))).toBeNull()
  })
})
