/**
 * ADEV-1481: an AWAITING-MERGE marker naming a commit that is not the PR's head was held on every
 * tick with nothing said on the task. It goes back to its agent once, as on web (ADEV-1131).
 */
import { describe, expect, it, vi } from 'vitest'
import { agentEmail } from '@/lib/brand/agent-emails'
import type { CloudHandoffComment } from '@/scripts/lib/cloud-handoff'
import { CORE_REPO, coreHandoffHoldReason, type CorePullRequest } from '@/scripts/lib/core-handoff'
import { isAwaitingMerge } from '@/scripts/lib/doing-release'
import { remoteHistory } from '@/scripts/lib/remote-history'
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

type Commits = Array<{ sha: string; parents: string[] }>
/** A `gh` that knows these `base...tip` ranges and answers 404 for any other, as GitHub does for an unknown commit. */
const ghKnowing = (ranges: Record<string, { status: string; commits?: Commits; total?: number }>) =>
  vi.fn((args: string[]) => {
    const range = args[1].split('/compare/')[1]
    const answer = ranges[range]
    if (!answer) throw new Error('Command failed: gh api\ngh: Not Found (HTTP 404)')
    const commits = answer.commits ?? []
    return JSON.stringify({ status: answer.status, total: answer.total ?? commits.length, commits })
  })
const own: Commits = [{ sha: MARKED, parents: ['m0'] }]
/** The agent pushed one more commit after its marker. */
const pushedOn = {
  [`${MARKED}...main`]: { status: 'diverged' },
  [`${MARKED}...${HEAD}`]: { status: 'ahead' },
  [`main...${MARKED}`]: { status: 'ahead', commits: own },
  [`main...${HEAD}`]: { status: 'ahead', commits: [...own, { sha: HEAD, parents: [MARKED] }] },
}

const judge = (over: {
  repo?: string; comments?: CloudHandoffComment[]; pr?: CorePullRequest
  openPrs?: CorePullRequest[]; gh?: (args: string[]) => string
} = {}) => {
  const repo = over.repo ?? CORE_REPO
  const comments = over.comments ?? [marker(repo)]
  const judged = over.pr ?? pr
  const why = coreHandoffHoldReason({ repo, pr: judged, listId: 'web', task, comments })
  return staleCoreHandoff({
    pr: judged, why, current: isAwaitingMerge(comments), identifier: task.identifier,
    openPrs: over.openPrs ?? [judged], history: remoteHistory(over.gh ?? ghKnowing(pushedOn), repo),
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
    expect(judge({ gh: ghKnowing({ ...pushedOn, [`${MARKED}...main`]: { status: 'ahead' } }) }).sendBack).toBeNull()
  })

  it('is left alone when the head only merged main (ADEV-1482)', () => {
    const merged = (extra: Commits) => ghKnowing({
      ...pushedOn, [`main...${HEAD}`]: { status: 'ahead', commits: [...own, ...extra, { sha: HEAD, parents: [MARKED, 'm1'] }] },
    })
    expect(judge({ gh: merged([]) })).toEqual({ sendBack: null, why: expect.stringContaining('merges of main') })
    // A merge of some other branch brings that branch's own commits with it.
    expect(judge({ gh: merged([{ sha: 'x1', parents: ['m0'] }]) }).sendBack).toContain(MARKED)
  })

  it('waits for the next tick when GitHub cannot answer, or truncates the commits', () => {
    const down = () => { throw new Error('gh: Bad Gateway (HTTP 502)') }
    expect(judge({ gh: down })).toEqual({ sendBack: null, why: expect.stringContaining('next tick') })
    const truncated = ghKnowing({ ...pushedOn, [`main...${HEAD}`]: { status: 'ahead', commits: own, total: 300 } })
    expect(judge({ gh: truncated })).toEqual({ sendBack: null, why: expect.stringContaining('next tick') })
  })

  it('asks GitHub nothing about a draft, a short sha or a marker naming the head', () => {
    const gh = ghKnowing(pushedOn)
    expect(judge({ gh, pr: { ...pr, isDraft: true } }).sendBack).toBeNull()
    expect(judge({ gh, comments: [marker(CORE_REPO, HEAD.slice(0, 8))] }).sendBack).toBeNull()
    expect(judge({ gh, comments: [marker(CORE_REPO, HEAD)] }).sendBack).toBeNull()
    expect(gh).not.toHaveBeenCalled()
  })
})
