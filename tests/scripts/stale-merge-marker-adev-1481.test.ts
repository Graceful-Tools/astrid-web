/**
 * ADEV-1481: an AWAITING-MERGE marker naming a commit that is not the PR's head was held on every
 * tick with nothing said on the task. It goes back to its agent once, as on web (ADEV-1131).
 */
import { describe, expect, it, vi } from 'vitest'
import { agentEmail } from '@/lib/brand/agent-emails'
import type { CloudHandoffComment } from '@/scripts/lib/cloud-handoff'
import { CORE_REPO, coreHandoffHoldReason, type CorePullRequest } from '@/scripts/lib/core-handoff'
import { isAwaitingMerge } from '@/scripts/lib/doing-release'
import { remoteContains } from '@/scripts/lib/remote-history'
import { staleCoreHandoff } from '@/scripts/lib/stalled-handoff'
import { stuckHandoffComment, stuckHandoffKind } from '@/scripts/lib/stuck-handoff'

const SIBLING = 'Graceful-Tools/astrid-android'
const MARKED = 'a'.repeat(40)
const HEAD = 'c'.repeat(40)
const agent = { id: 'claude-id', email: agentEmail('claude') }
const task = {
  id: 't1', identifier: 'ADEV-1481', completed: false, statusRole: 'doing',
  assignee: agent, lists: [{ id: 'web', ownerId: 'jon' }],
}
const comment = (content: string, minute: number): CloudHandoffComment => ({
  authorId: agent.id, author: { isAIAgent: true, email: agent.email }, content,
  createdAt: `2026-12-29T10:0${minute}:00.000Z`,
})
const marker = (repo: string, sha = MARKED) => comment(`Done.\n\nAWAITING-MERGE: ${repo}#354 ${sha}`, 0)
const pr: CorePullRequest = {
  number: 354, headRefName: 'agent/claude-code/ADEV-1481-x', headRefOid: HEAD, baseRefName: 'main',
  isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', files: [{ path: 'src/x.rs' }],
}

/** A `gh` that knows these `base...tip` ranges and answers 404 for any other, as GitHub does for an unknown commit. */
const ghKnowing = (ranges: Record<string, string>) =>
  vi.fn((args: string[]) => {
    const status = ranges[args[1].split('/compare/')[1]]
    if (!status) throw new Error('Command failed: gh api\ngh: Not Found (HTTP 404)')
    return `${status}\n`
  })
/** The agent pushed one more commit after its marker. */
const pushedOn = { [`${MARKED}...main`]: 'diverged', [`${MARKED}...${HEAD}`]: 'ahead' }

const judge = (over: {
  repo?: string; comments?: CloudHandoffComment[]; pr?: CorePullRequest
  openPrs?: CorePullRequest[]; gh?: (args: string[]) => string; mainMergeUnknown?: () => boolean
} = {}) => {
  const repo = over.repo ?? CORE_REPO
  const comments = over.comments ?? [marker(repo)]
  const judged = over.pr ?? pr
  const why = coreHandoffHoldReason({ repo, pr: judged, listId: 'web', task, comments })
  return staleCoreHandoff({
    pr: judged, why, current: isAwaitingMerge(comments), identifier: task.identifier,
    openPrs: over.openPrs ?? [judged], contains: remoteContains(over.gh ?? ghKnowing(pushedOn), repo),
    mainMergeUnknown: over.mainMergeUnknown ?? (() => false),
  })
}

describe('ADEV-1481: a stale AWAITING-MERGE marker', () => {
  it.each([CORE_REPO, SIBLING])('%s: goes back to its agent, and a second tick does not repeat it', repo => {
    const reason = judge({ repo }).sendBack
    expect(reason).toContain(MARKED)
    expect(stuckHandoffKind(reason)).toBe('marker-mismatch')

    const sent = stuckHandoffComment({ why: reason!, number: 354, repo, branch: pr.headRefName, headSha: HEAD })
    expect(sent).toContain(`${repo}#354`)
    expect(judge({ repo, comments: [marker(repo), comment(sent, 5)] }).sendBack).toBeNull()
  })

  it('goes back when the marked commit was force-pushed away or never pushed', () => {
    expect(judge({ gh: ghKnowing({}) }).sendBack).toContain(MARKED)
  })

  it('is left alone when it is the head of the task\'s other open PR (ADEV-1273)', () => {
    const other = { ...pr, number: 355, headRefName: 'agent/claude-code/ADEV-1481-y', headRefOid: MARKED }
    expect(judge({ openPrs: [pr, other] })).toEqual({ sendBack: null, why: expect.stringContaining("not this PR's handoff") })
  })

  it('is left alone when it is already on main (ADEV-1273)', () => {
    expect(judge({ gh: ghKnowing({ ...pushedOn, [`${MARKED}...main`]: 'ahead' }) }).sendBack).toBeNull()
  })

  it('waits for the next tick when GitHub cannot answer, or git could not check for a merge of main (ADEV-1482)', () => {
    const down = () => { throw new Error('gh: Bad Gateway (HTTP 502)') }
    expect(judge({ gh: down })).toEqual({ sendBack: null, why: expect.stringContaining('next tick') })
    expect(judge({ mainMergeUnknown: () => true })).toEqual({ sendBack: null, why: expect.stringContaining('next tick') })
  })

  it('asks GitHub nothing about a draft, a short sha or a marker naming the head', () => {
    const gh = ghKnowing(pushedOn)
    expect(judge({ gh, pr: { ...pr, isDraft: true } }).sendBack).toBeNull()
    expect(judge({ gh, comments: [marker(CORE_REPO, HEAD.slice(0, 8))] }).sendBack).toBeNull()
    expect(judge({ gh, comments: [marker(CORE_REPO, HEAD)] }).sendBack).toBeNull()
    expect(gh).not.toHaveBeenCalled()
  })
})
