/**
 * ADEV-1399: finished web work that only the owner can clear reaches the owner, once, and the cloud
 * run that finished it stays green. ADEV-1377 passed its security review with a high-risk rating;
 * the ship bot sent it back as red work and a second run was spent only on posting the card.
 */
import { describe, expect, it } from 'vitest'
import { agentEmail, customAgentEmail } from '@/lib/brand/agent-emails'
import {
  cardedHandoffEligible,
  cloudHandoffEligible,
  mergeApprovalRequestComment,
  mergeCardForHead,
  mergeCardHandover,
  type CloudHandoffComment,
} from '@/scripts/lib/cloud-handoff'
import { SECURITY_REVIEW_CHECK, SECURITY_REVIEW_WORKFLOW, type PullRequestSummary } from '@/scripts/lib/land-and-deploy'
import { reworkReason } from '@/scripts/lib/pr-rework'
import { comment as reviewComment, ratedHighRisk } from '@/scripts/lib/security-review-verdict.mjs'
import { webMergeCardDue } from '@/scripts/lib/stalled-handoff'

const head = 'c'.repeat(40)
const agent = { id: 'claude-id', email: agentEmail('claude') }
const owner = { id: 'jon', email: 'jon@example.test' }
const task = {
  id: 't1', identifier: 'ADEV-1377', completed: false, statusRole: 'doing',
  assignee: agent, lists: [{ id: 'web', ownerId: 'jon' }],
}
const held = { ...task, statusRole: 'ready', assignee: owner }
const says = (content: string, minute: number, over: Partial<CloudHandoffComment> = {}): CloudHandoffComment => ({
  authorId: agent.id, author: { isAIAgent: true, email: agent.email }, content,
  createdAt: `2026-12-28T17:0${minute}:00.000Z`, ...over,
})
const marker = says(`Done.\n\nAWAITING-DEPLOY: ${head}`, 0)
const card = (sha = head, minute = 1) => says(mergeApprovalRequestComment({ prNumber: 1613, headSha: sha, why: 'High risk.' }), minute)

const green = { name: 'Typecheck, Lint & Unit Tests', bucket: 'pass', workflow: 'CI' }
const redReview = { name: SECURITY_REVIEW_CHECK, bucket: 'fail', workflow: SECURITY_REVIEW_WORKFLOW }
const pr = (over: Partial<PullRequestSummary> = {}): PullRequestSummary => ({
  number: 1613, headRefName: 'agent/claude-code/ADEV-1377-messages-service', baseRefName: 'main', headRefOid: head,
  url: 'https://github.com/o/r/pull/1613', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'UNSTABLE',
  files: [{ path: 'prisma/schema.prisma' }], checks: [green, redReview],
  cloudHandoffValid: true, handoffCurrent: true, reviewRatedHighRisk: true, ...over,
})
const due = (over: Partial<Parameters<typeof webMergeCardDue>[0]> = {}) =>
  webMergeCardDue({ pr: pr(), task, comments: [marker], canMergeWorkflows: true, ...over })

describe('ADEV-1399: reading the review of one commit', () => {
  const review = (verdict: string, risk: string, sha = head, createdAt = '2026-12-28T16:49:08Z', login = 'github-actions') => ({
    author: { login }, createdAt,
    body: reviewComment({ verdict, risk, summary: 'Adds a token.', findings: [], reason: 'why' }, { headSha: sha, runUrl: 'https://x.test' }),
  })

  it('is true only for a pass rated high, at this head, from the workflow', () => {
    expect(ratedHighRisk([review('pass', 'high')], head)).toBe(true)
    expect(ratedHighRisk([review('fail', 'high')], head)).toBe(false)
    expect(ratedHighRisk([review('pass', 'high', 'd'.repeat(40))], head)).toBe(false)
    expect(ratedHighRisk([review('pass', 'high', head, undefined, 'someone')], head)).toBe(false)
    expect(ratedHighRisk([], head)).toBe(false)
  })

  it('the newest review of the head wins', () => {
    const later = '2026-12-28T17:49:08Z'
    expect(ratedHighRisk([review('fail', 'high', head, later), review('pass', 'high')], head)).toBe(false)
    expect(ratedHighRisk([review('fail', 'high'), review('pass', 'high', head, later)], head)).toBe(true)
  })
})

describe('ADEV-1399: the ship bot asks the owner instead of sending the work back', () => {
  it('posts one card, hands the task over, and does not call it rework', () => {
    expect(reworkReason(pr())).toBeNull()
    const asked = due()
    expect(asked?.comment).toContain(`MERGE-APPROVAL-REQUEST: #1613 ${head}`)
    expect(asked?.comment).toContain('https://github.com/o/r/pull/1613')
    expect(asked?.handover).toEqual(mergeCardHandover(task))

    // The next tick: the owner holds it, so the handoff is not the agent's and nothing repeats.
    const comments = [marker, says(asked!.comment!, 1)]
    const valid = cloudHandoffEligible({ branch: pr().headRefName, headSha: head, listId: 'web', task: held, comments })
    const next = pr({ cloudHandoffValid: valid, mergeCardForHead: mergeCardForHead({ prNumber: 1613, headSha: head, task: held, comments }) })
    expect(due({ pr: next, task: held, comments })).toBeNull()
    expect(reworkReason(next)).toBeNull()
  })

  it('only hands over when the agent posted the card and kept the task', () => {
    const comments = [marker, card()]
    const carded = pr({ reviewRatedHighRisk: false, mergeCardForHead: true })
    expect(due({ pr: carded, comments })).toEqual({ comment: null, handover: mergeCardHandover(task) })
  })

  it('still sends back a review that failed the change, and a second red check', () => {
    expect(reworkReason(pr({ reviewRatedHighRisk: false }))).toContain(SECURITY_REVIEW_CHECK)
    expect(due({ pr: pr({ reviewRatedHighRisk: false }) })).toBeNull()

    const twoRed = pr({ checks: [green, redReview, { name: 'e2e', bucket: 'fail', workflow: 'E2E' }] })
    expect(reworkReason(twoRed)).toBe('its checks finished red (e2e)')
    expect(due({ pr: twoRed })).toBeNull()
  })

  it('asks nothing while checks run, on a conflict, once approved, or after the handoff lapsed', () => {
    expect(due({ pr: pr({ checks: [green, redReview, { name: 'e2e', bucket: 'pending', workflow: 'E2E' }] }) })).toBeNull()
    expect(due({ pr: pr({ mergeable: 'CONFLICTING' }) })).toBeNull()
    expect(due({ pr: pr({ personApproved: true }) })).toBeNull()
    expect(due({ pr: pr({ handoffCurrent: false }) })).toBeNull()
  })

  it('ADEV-1483: does not ask about a PR into another branch, which approval cannot land', () => {
    expect(due({ pr: pr({ baseRefName: 'feature' }) })).toBeNull()
  })
})

describe('ADEV-1399: a carded task the owner holds is a valid cloud handoff', () => {
  const eligible = (over: Partial<Parameters<typeof cardedHandoffEligible>[0]> = {}) => cardedHandoffEligible({
    branch: pr().headRefName, headSha: head, prNumber: 1613, listId: 'web', task: held, comments: [marker, card()], ...over,
  })

  it('accepts it, where the ordinary rule does not', () => {
    expect(cloudHandoffEligible({ branch: pr().headRefName, headSha: head, listId: 'web', task: held, comments: [marker, card()] })).toBe(false)
    expect(eligible()).toBe(true)
  })

  it('accepts one comment that carries both the marker and the card', () => {
    expect(eligible({ comments: [says(`AWAITING-DEPLOY: ${head}\n\n${card().content}`, 0)] })).toBe(true)
  })

  it("accepts the board owner's own Claude, and nobody else's (ADEV-1403)", () => {
    const personal = { id: 'own-claude', email: customAgentEmail('k3x9'), kind: 'claude' }
    const comments = [marker, card()].map(comment => (
      { ...comment, authorId: personal.id, author: { isAIAgent: true, email: personal.email } }))
    expect(eligible({ comments, ownAgents: [{ ...personal, ownerId: 'jon' }] })).toBe(true)
    expect(eligible({ comments, ownAgents: [{ ...personal, ownerId: 'cathy' }] })).toBe(false)
    expect(eligible({ comments, ownAgents: [{ ...personal, kind: 'codex', ownerId: 'jon' }] })).toBe(false)
    expect(eligible({ comments })).toBe(false)
  })

  it('refuses it without a card for this PR at this head, or with another marker, lane, holder, board or branch', () => {
    expect(eligible({ comments: [marker] })).toBe(false)
    expect(eligible({ prNumber: 9 })).toBe(false)
    expect(eligible({ comments: [marker, card('d'.repeat(40))] })).toBe(false)
    expect(eligible({ comments: [says(`AWAITING-DEPLOY: ${'d'.repeat(40)}`, 0), card()] })).toBe(false)
    expect(eligible({ comments: [{ ...marker, authorId: 'x', author: { isAIAgent: false, email: 'x@example.test' } }, card()] })).toBe(false)
    expect(eligible({ task: { ...held, statusRole: null } })).toBe(false)
    expect(eligible({ task: { ...held, completed: true } })).toBe(false)
    expect(eligible({ task: { ...held, assignee: { id: 'other', email: 'other@example.test' } } })).toBe(false)
    expect(eligible({ listId: 'ios' })).toBe(false)
    expect(eligible({ branch: 'agent/codex/ADEV-1377-x' })).toBe(false)
    expect(eligible({ branch: 'agent/claude-code/ADEV-1378-x' })).toBe(false)
  })
})
