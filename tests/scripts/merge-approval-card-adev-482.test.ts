/**
 * ADEV-482 — Jon approves a held merge from Astrid, never GitHub.
 * Jon, 2026-11-29: "I want to be able to work on Astrid. Not go to GitHub!" The ship bot holds a
 * `.github/` change or a failed security review "so a person decides"; the person now decides on a
 * Decision card on the task, and only that person's tap, at that exact head, lifts the hold.
 */
import { describe, it, expect } from 'vitest'
import { mergeApprovalRequestComment, personApprovedMerge, type CloudHandoffComment } from '@/scripts/lib/cloud-handoff'
import { landablePullRequests, RUNNER_PR_MARKER, type PullRequestSummary } from '@/scripts/lib/land-and-deploy'
import { agentEmail } from '@/lib/brand/agent-emails'

const head = 'd'.repeat(40)
const jon = 'jon-1'
const agent = 'ai-agent-claude'
const task = { identifier: 'ADEV-482', assignee: { id: agent, email: agentEmail('claude') }, lists: [{ id: 'web', ownerId: jon }] }
const card = (sha = head, n = 1142, at = '2026-11-30T01:00:00Z', by = agent): CloudHandoffComment => ({
  authorId: by, createdAt: at, author: { isAIAgent: by === agent },
  content: mergeApprovalRequestComment({ prNumber: n, headSha: sha, why: 'Widens the ship bot.' }),
})
const reply = (content: string, at = '2026-11-30T01:13:00Z', by = jon, ai = false): CloudHandoffComment =>
  ({ authorId: by, createdAt: at, content, author: { isAIAgent: ai } })
const approved = (comments: CloudHandoffComment[], sha = head) =>
  personApprovedMerge({ prNumber: 1142, headSha: sha, task, comments })

describe('personApprovedMerge (ADEV-482)', () => {
  it("lifts the hold on the owner's '1 — Land it' after a card naming this PR at this head", () => {
    expect(approved([card(), reply('1 — Land it')])).toBe(true)
    expect(approved([card(), reply('1 - Land it')])).toBe(true)
  })

  it('does not count option 2, or a reply from before the card', () => {
    expect(approved([card(), reply('2 — Not yet')])).toBe(false)
    expect(approved([reply('1 — Land it', '2026-11-30T00:59:00Z'), card()])).toBe(false)
  })

  it('a push after the card voids it: the head must match the newest card', () => {
    expect(approved([card(), reply('1 — Land it')], 'e'.repeat(40))).toBe(false)
    expect(approved([card('e'.repeat(40), 1142, '2026-11-30T00:30:00Z'), card(), reply('1 — Land it')])).toBe(true)
    expect(approved([card(), card('e'.repeat(40), 1142, '2026-11-30T01:05:00Z'), reply('1 — Land it')])).toBe(false)
  })

  it('only the owner counts: never an agent, never another member', () => {
    expect(approved([card(), reply('1 — Land it', undefined, agent, true)])).toBe(false)
    expect(approved([card(), reply('1 — Land it', undefined, 'member-2')])).toBe(false)
    expect(approved([card(), { authorId: jon, createdAt: '2026-11-30T01:13:00Z', content: '1 — Land it' }])).toBe(false)
  })

  it('only a card from the assigned agent, for this PR, counts', () => {
    expect(approved([card(head, 1142, undefined, 'someone-else'), reply('1 — Land it')])).toBe(false)
    expect(approved([card(head, 999), reply('1 — Land it')])).toBe(false)
  })
})

describe('personApprovedMerge typed replies (ADEV-866)', () => {
  it("accepts an owner's typed option-1 label, ignoring case, spacing and trailing punctuation", () => {
    for (const text of ['Land it', ' land it. ', 'LAND IT!', '1', '1 Land it', '1. Land it']) {
      expect(approved([card(), reply(text)]), text).toBe(true)
    }
  })

  it('does not accept other text, and keeps the owner, agent and card checks', () => {
    for (const text of ['Not yet', 'land it later', '2', 'Land it after lunch', '']) {
      expect(approved([card(), reply(text)]), text).toBe(false)
    }
    expect(approved([card(), reply('Land it', undefined, agent, true)])).toBe(false)
    expect(approved([card(), reply('Land it', undefined, 'member-2')])).toBe(false)
    expect(approved([reply('Land it', '2026-11-30T00:59:00Z'), card()])).toBe(false)
    expect(approved([card(), reply('Land it')], 'e'.repeat(40))).toBe(false)
  })
})

describe('the ship bot honours the approval (ADEV-482)', () => {
  const pr = (over: Partial<PullRequestSummary> = {}): PullRequestSummary => ({
    number: 1142, headRefName: 'agent/claude-code/ADEV-482', baseRefName: 'main', headRefOid: head, body: RUNNER_PR_MARKER,
    cloudHandoffValid: true, isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'UNSTABLE',
    files: [{ path: 'scripts/lib/land-and-deploy.ts' }],
    checks: [{ name: 'Typecheck, Lint & Unit Tests', bucket: 'pass' },
      { name: 'agent-security-review', bucket: 'fail', workflow: 'Agent Security Review' }] as PullRequestSummary['checks'],
    ...over,
  })

  it('holds a failed security review until the owner approves, then lands it', () => {
    expect(landablePullRequests([pr()]).land).toHaveLength(0)
    expect(landablePullRequests([pr({ personApproved: true })]).land.map(p => p.number)).toEqual([1142])
  })

  it('holds a .github change until the owner approves, then lands it', () => {
    const prompt = pr({ mergeStateStatus: 'CLEAN', files: [{ path: '.github/agent-run-prompt.md' }], checks: [{ name: 'ci', bucket: 'pass' }] })
    expect(landablePullRequests([prompt]).land).toHaveLength(0)
    expect(landablePullRequests([{ ...prompt, personApproved: true }]).land).toHaveLength(1)
  })

  it('ADEV-520: a workflow file stays held even when approved, since the bot app cannot merge it', () => {
    const workflow = pr({ mergeStateStatus: 'CLEAN', files: [{ path: '.github/workflows/ci.yml' }], checks: [{ name: 'ci', bucket: 'pass' }] })
    const decision = landablePullRequests([{ ...workflow, personApproved: true }])
    expect(decision.land).toHaveLength(0)
    expect(decision.skipped[0]?.why).toMatch(/no workflow lander token/)
  })

  it('approval never lifts a red required gate or a missing handoff', () => {
    const red = pr({ personApproved: true, checks: [{ name: 'Typecheck, Lint & Unit Tests', bucket: 'fail' },
      { name: 'agent-security-review', bucket: 'fail', workflow: 'Agent Security Review' }] as PullRequestSummary['checks'] })
    expect(landablePullRequests([red]).land).toHaveLength(0)
    expect(landablePullRequests([pr({ personApproved: true, cloudHandoffValid: false })]).land).toHaveLength(0)
  })
})
