/**
 * ADEV-1362: finished work the ship bot could not land sat silently in Doing. One test per stall
 * (a draft, a branch name the bot refuses, a core `.github/` PR), and for each, that a second tick
 * does not act again.
 */
import { describe, expect, it, vi } from 'vitest'
import { agentEmail } from '@/lib/brand/agent-emails'
import { agentBranchTaskId, branchToUse, mergeCardHandover, type CloudHandoffComment } from '@/scripts/lib/cloud-handoff'
import {
  CORE_REPO,
  coreHandoffEligible,
  coreHandoffHoldReason,
  mergeHandoffHolders,
  type CorePullRequest,
} from '@/scripts/lib/core-handoff'
import { isAwaitingDeploy, isAwaitingMerge } from '@/scripts/lib/doing-release'
import { mergeCardDue, refusedBranchPr, settleDraft, stuckHolderFor } from '@/scripts/lib/stalled-handoff'
import { stuckHandoffComment, stuckHandoffKind } from '@/scripts/lib/stuck-handoff'

const head = 'c'.repeat(40)
const agent = { id: 'claude-id', email: agentEmail('claude') }
const task = {
  id: 't1', identifier: 'ADEV-1346', completed: false, statusRole: 'doing',
  assignee: agent, lists: [{ id: 'web', ownerId: 'jon' }],
}
const comment = (content: string, minute: number, over: Partial<CloudHandoffComment> = {}): CloudHandoffComment => ({
  authorId: agent.id, author: { isAIAgent: true, email: agent.email }, content,
  createdAt: `2026-12-27T10:0${minute}:00.000Z`, ...over,
})
const mergeMarker = comment(`Done.\n\nAWAITING-MERGE: ${CORE_REPO}#354 ${head}`, 0)
const corePr = (over: Partial<CorePullRequest> = {}): CorePullRequest => ({
  number: 354, headRefName: 'agent/claude-code/ADEV-1346-x', headRefOid: head, baseRefName: 'main',
  isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', cloudHandoffValid: true,
  checks: [{ name: 'core (linux)', bucket: 'pass' }], files: [{ path: 'crates/x.rs' }], ...over,
})

describe('ADEV-1362 stall 1: a draft with a current handoff', () => {
  const draft = { number: 1603, headRefOid: head, isDraft: true, cloudHandoffValid: true, handoffCurrent: true }

  it('marks the PR ready, and a second tick does nothing', () => {
    const gh = vi.fn((args: string[]) => (args[0] === 'api' ? '' : 'ok'))
    expect(settleDraft({ pr: draft, gh, repo: 'o/r' })).toEqual({ state: 'ready' })
    expect(gh).toHaveBeenCalledWith(['pr', 'ready', '1603', '--repo', 'o/r'])
    gh.mockClear()
    expect(settleDraft({ pr: { ...draft, isDraft: false }, gh, repo: 'o/r' })).toBeNull()
    expect(gh).not.toHaveBeenCalled()
  })

  it('goes back to its agent once when GitHub refuses', () => {
    const gh = (args: string[]) => {
      if (args[0] === 'api') return ''
      throw new Error('Resource not accessible by integration')
    }
    const settled = settleDraft({ pr: draft, gh, repo: 'o/r' })
    expect(settled?.state).toBe('refused')
    const reason = settled?.state === 'refused' ? settled.reason : ''
    expect(stuckHandoffKind(reason)).toBe('draft')
    const sent = stuckHandoffComment({ why: reason, number: 1603, branch: 'agent/claude-code/ADEV-1357', headSha: head })
    const marker = comment(`AWAITING-DEPLOY: ${head}`, 0)
    expect(isAwaitingDeploy([marker])).toBe(true)
    const handoffCurrent = isAwaitingDeploy([marker, comment(sent, 5)])
    expect(handoffCurrent).toBe(false)
    expect(settleDraft({ pr: { ...draft, handoffCurrent }, gh, repo: 'o/r' })).toBeNull()
  })

  it('leaves alone a draft with no live handoff', () => {
    const gh = vi.fn(() => '')
    expect(settleDraft({ pr: { ...draft, cloudHandoffValid: false }, gh, repo: 'o/r' })).toBeNull()
    expect(gh).not.toHaveBeenCalled()
  })

  it('never overrides a person who turned the PR back into a draft, nor guesses when that is unreadable', () => {
    const gh = vi.fn((args: string[]) => (args[0] === 'api' ? 'ready_for_review Bot\nconvert_to_draft User\n' : 'ok'))
    expect(settleDraft({ pr: draft, gh, repo: 'o/r' })?.state).toBe('held')
    const unreadable = vi.fn((args: string[]): string => { throw new Error(`HTTP 502 ${args[0]}`) })
    expect(settleDraft({ pr: draft, gh: unreadable, repo: 'o/r' })?.state).toBe('held')
    for (const [args] of [...gh.mock.calls, ...unreadable.mock.calls]) expect(args[0]).toBe('api')
  })
})

describe('ADEV-1362 stall 2: a branch name the bot refuses', () => {
  const pr = corePr({ headRefName: 'fix/adev-1346-rules' })

  it('astrid-core: the task holding the handoff goes back, and a second tick does not repeat it', () => {
    const first = mergeHandoffHolders(CORE_REPO, [{ task, comments: [mergeMarker], current: isAwaitingMerge([mergeMarker]) }])
    const why = coreHandoffHoldReason({ repo: CORE_REPO, pr, listId: 'web', holders: first })
    expect(stuckHolderFor({ repo: CORE_REPO, number: pr.number, why, holders: first })?.id).toBe('t1')

    const sent = stuckHandoffComment({ why: why!, number: 354, repo: CORE_REPO, branch: pr.headRefName, headSha: head })
    expect(sent).toContain('ADEV-1346')
    const comments = [mergeMarker, comment(sent, 5)]
    const second = mergeHandoffHolders(CORE_REPO, [{ task, comments, current: isAwaitingMerge(comments) }])
    expect(stuckHolderFor({ repo: CORE_REPO, number: pr.number, why, holders: second })).toBeNull()
  })

  it('web: finds the open PR at the handed-off head whose branch can never land', () => {
    const open = (headRefName: string, number = 7) => ({ number, headRefName, headRefOid: head })
    expect(refusedBranchPr(head, [open('fix/adev-1346-rules')])?.number).toBe(7)
    expect(refusedBranchPr(head.slice(0, 8), [open('agent/claude-code/3f2a-thing')])?.number).toBe(7)
    // Landable names, the landing sweep's own (awtd), Copilot's native branch, and a re-pushed head.
    expect(refusedBranchPr(head, [open('agent/claude-code/ADEV-1346-x')])).toBeNull()
    expect(refusedBranchPr(head, [open('fix/awtd-1346-x')])).toBeNull()
    expect(refusedBranchPr(head, [open('copilot/fix-thing')])).toBeNull()
    expect(refusedBranchPr(head, [open('fix/adev-1346-rules'), open('agent/claude-code/ADEV-1346-x', 8)])).toBeNull()
    expect(refusedBranchPr('d'.repeat(40), [open('fix/adev-1346-rules')])).toBeNull()
  })

  it('ADEV-1705, web: refuses a branch named after another task, for the task that holds the handoff', () => {
    const open = (headRefName: string, number = 1791) => ({ number, headRefName, headRefOid: head })
    const wrong = open('agent/claude-code/ADEV-1680-sort-dot')
    expect(refusedBranchPr(head, [wrong], { identifier: 'ADEV-1681' })?.number).toBe(1791)
    expect(refusedBranchPr(head, [open('agent/claude-code/adev-1681-sort-dot')], { identifier: 'ADEV-1681' })).toBeNull()
    // The same commit on a properly named branch wins, and the landing sweep keeps its awtd branches.
    expect(refusedBranchPr(head, [wrong, open('agent/claude-code/ADEV-1681-sort-dot', 1801)], { identifier: 'ADEV-1681' })).toBeNull()
    expect(refusedBranchPr(head, [open('fix/awtd-1680-x')], { identifier: 'ADEV-1681' })).toBeNull()
    // One PR finishing two tasks lands through the task its branch names.
    expect(refusedBranchPr(head, [wrong], { identifier: 'ADEV-1681', landsFor: ['ADEV-1680'] })).toBeNull()
  })

  it.each(['claude', 'copilot', 'codex'])('ADEV-1705: the branch a %s claim prints is one the bot takes for that task', mailbox => {
    const branch = /^Branch: (\S+)-<slug> /.exec(branchToUse(mailbox, 'ADEV-1681'))?.[1] ?? ''
    expect(agentBranchTaskId(branch)).toBe('ADEV-1681')
    expect(refusedBranchPr(head, [{ number: 7, headRefName: branch, headRefOid: head }], { identifier: 'ADEV-1681' })).toBeNull()
  })
})

describe('ADEV-1362 stall 3: a core PR only a person can clear', () => {
  const github = corePr({
    files: [{ path: '.github/workflows/ci.yml' }],
    patches: [{ path: '.github/workflows/ci.yml', status: 'modified', patch: '+    timeout-minutes: 20' }],
  })
  const due = (over: Partial<Parameters<typeof mergeCardDue>[0]> = {}) =>
    mergeCardDue({ repo: CORE_REPO, pr: github, current: true, task, comments: [mergeMarker], canMergeWorkflows: true, ...over })

  it('posts the merge card and hands the task to the owner, once', () => {
    const card = due()
    expect(card?.comment).toContain(`MERGE-APPROVAL-REQUEST: #354 ${head}`)
    expect(card?.comment).toContain('.github/workflows/ci.yml')
    expect(card?.handover).toEqual(mergeCardHandover(task))

    const comments = [mergeMarker, comment(card!.comment!, 5)]
    const handed = { ...task, statusRole: 'ready', assignee: { id: 'jon', email: 'jon@example.test' } }
    const valid = coreHandoffEligible({ repo: CORE_REPO, pr: github, listId: 'web', task: handed, comments })
    expect(valid).toBe(false)
    expect(due({ task: handed, comments, pr: { ...github, cloudHandoffValid: valid } })).toBeNull()
  })

  it('retries only the handover when the card is there but the task is still with the agent', () => {
    const comments = [mergeMarker, comment(due()!.comment!, 5)]
    expect(due({ comments })).toEqual({ comment: null, handover: mergeCardHandover(task) })
    const reply = comment('2 — Not yet', 6, { authorId: 'jon', author: { isAIAgent: false } })
    expect(due({ comments: [...comments, reply] })).toBeNull()
  })

  it('asks nothing while the PR is red, running, conflicted, a draft, approved or landable by itself', () => {
    const pr = (over: Partial<CorePullRequest>) => due({ pr: { ...github, ...over } })
    expect(pr({ checks: [{ name: 'c', bucket: 'fail' }] })).toBeNull()
    expect(pr({ checks: [{ name: 'c', bucket: 'pending' }] })).toBeNull()
    expect(pr({ mergeable: 'CONFLICTING' })).toBeNull()
    expect(pr({ isDraft: true })).toBeNull()
    expect(pr({ personApproved: true })).toBeNull()
    expect(pr({ files: [{ path: 'crates/x.rs' }], patches: undefined })).toBeNull()
    expect(due({ current: false })).toBeNull()
  })

  it('says so when no token here may merge workflow files, where GitHub reads BLOCKED', () => {
    const card = due({ canMergeWorkflows: false, pr: { ...github, mergeStateStatus: 'BLOCKED' } })
    expect(card?.comment).toMatch(/cannot merge workflow files/)
  })
})
