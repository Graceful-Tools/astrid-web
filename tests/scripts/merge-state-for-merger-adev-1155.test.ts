/**
 * ADEV-1155 — `mergeStateStatus` depends on who asks. The ship job's token cannot merge a
 * `.github/workflows/` change, so GitHub answers BLOCKED for it where the lander token's read is
 * CLEAN (#1470 sat held on "merge state BLOCKED" with every check green).
 */
import { describe, expect, it } from 'vitest'
import { landablePullRequests, rereadForMerger, type PullRequestSummary } from '@/scripts/lib/land-and-deploy'

const workflowPr: PullRequestSummary = {
  number: 1470,
  headRefName: 'agent/claude-code/ADEV-1137-workflow',
  baseRefName: 'main',
  headRefOid: 'a'.repeat(40),
  cloudHandoffValid: true,
  handoffCurrent: true,
  personApproved: true,
  isDraft: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'BLOCKED',
  files: [{ path: '.github/workflows/ci.yml' }],
  checks: [{ name: 'build', bucket: 'pass' }],
}

describe('ADEV-1155: merge state is read with the token that will merge', () => {
  it('ADEV-1155: BLOCKED for the job token, CLEAN for the lander token, is landable', () => {
    const held = landablePullRequests([workflowPr], { canMergeWorkflows: true })
    expect(held.skipped[0]?.why).toBe('merge state BLOCKED')

    const reread = rereadForMerger(workflowPr, true, () => ({ mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }))
    expect(landablePullRequests([reread], { canMergeWorkflows: true }).land.map(pr => pr.number)).toEqual([1470])
    expect(workflowPr.mergeStateStatus).toBe('BLOCKED')
  })

  it('ADEV-1155: a PR still BLOCKED for the lander token stays held', () => {
    const reread = rereadForMerger(workflowPr, true, () => ({ mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED' }))
    const decision = landablePullRequests([reread], { canMergeWorkflows: true })
    expect(decision.land).toEqual([])
    expect(decision.skipped[0]?.why).toBe('merge state BLOCKED')
  })

  it('ADEV-1155: a lander read that skips a required review is not trusted', () => {
    for (const reviewDecision of ['REVIEW_REQUIRED', 'CHANGES_REQUESTED']) {
      const reread = rereadForMerger(workflowPr, true, () => ({ mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision }))
      expect(landablePullRequests([reread], { canMergeWorkflows: true }).land).toEqual([])
    }
  })

  it('ADEV-1155: no re-read when the merging token is the reading one; an unreadable re-read keeps the listing', () => {
    let calls = 0
    expect(rereadForMerger(workflowPr, false, () => { calls++; return { mergeStateStatus: 'CLEAN' } })).toBe(workflowPr)
    expect(calls).toBe(0)
    expect(rereadForMerger(workflowPr, true, () => { throw new Error('unreadable') })).toBe(workflowPr)
  })
})
