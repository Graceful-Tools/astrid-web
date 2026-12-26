/**
 * ADEV-1273: a task with a second PR was reported live on its first PR's merge, and an open,
 * superseded PR kept sending it back. The cases are ADEV-1270's, 2026-12-26.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { REWORK_MARKER, isAwaitingDeploy } from '@/scripts/lib/doing-release'
import {
  UNLANDED_GRACE_MS,
  markerAddsNothing,
  markerLanding,
  markerOfAnotherPr,
  unlandedIsDue,
  unlandedMarkerComment,
  type MergedPullRequest,
} from '@/scripts/lib/marker-landing'
import { parseBlockedConditions } from '@/lib/ready-queue-scope'

const FIRST_HEAD = '05d0e88b'.padEnd(40, '0')
const FIRST_MERGE = 'caee2173'.padEnd(40, '0')
const PUSHED_AFTER_MERGE = '0f68d373'.padEnd(40, '0')
const SECOND_HEAD = '97a392ea'.padEnd(40, '0')
const SUPERSEDED_HEAD = 'b213840a'.padEnd(40, '0')

const first: MergedPullRequest = {
  number: 1565, headRefName: 'agent/claude-code/ADEV-1270-lanes-reuse-list-board', headRefOid: FIRST_HEAD, mergeCommit: FIRST_MERGE,
}
const second = { number: 1567, headRefName: 'agent/claude-code/ADEV-1270-header-height', headRefOid: SECOND_HEAD }
const superseded = { number: 1564, headRefName: 'agent/claude-code/ADEV-1270-board-column-parity', headRefOid: SUPERSEDED_HEAD }

/** ancestor → everything that contains it. */
const history: Record<string, string[]> = {
  [FIRST_HEAD]: ['origin/main', FIRST_MERGE, PUSHED_AFTER_MERGE, SECOND_HEAD],
  [FIRST_MERGE]: ['origin/main', SECOND_HEAD],
}
const contains = (commit: string, tip: string) => commit === tip || (history[commit] ?? []).includes(tip)
const base = { identifier: 'ADEV-1270', openPrs: [], mergedPrs: [first], contains, addsNothing: () => false }

describe('ADEV-1273: which commit answers for a handoff marker', () => {
  it('keeps waiting when the marker is the head of an open PR, though an older PR merged', () => {
    expect(markerLanding({ ...base, sha: SECOND_HEAD, openPrs: [second] })).toEqual({ state: 'waiting' })
  })

  it('is unlanded when the marker adds changes on top of the merged PR and no open PR has it', () => {
    expect(markerLanding({ ...base, sha: PUSHED_AFTER_MERGE, openPrs: [superseded] })).toEqual({ state: 'unlanded', pr: first })
  })

  it('still uses the merge commit when the marker adds nothing (ADEV-875)', () => {
    expect(markerLanding({ ...base, sha: PUSHED_AFTER_MERGE, addsNothing: () => true })).toEqual({ state: 'landed', sha: FIRST_MERGE })
  })

  it('waits when the open PRs could not be read, or the marker is a PR that merged a moment ago', () => {
    expect(markerLanding({ ...base, sha: SECOND_HEAD, openPrs: null })).toEqual({ state: 'waiting' })
    const justMerged = { ...second, mergeCommit: 'f'.repeat(40) }
    expect(markerLanding({ ...base, sha: SECOND_HEAD, mergedPrs: [justMerged, first] })).toEqual({ state: 'waiting' })
  })

  it('matches a short marker sha to the open PR head', () => {
    expect(markerLanding({ ...base, sha: SECOND_HEAD.slice(0, 8), openPrs: [second] })).toEqual({ state: 'waiting' })
  })
})

describe('ADEV-1273: an open PR is not judged by a marker that is another PR\'s', () => {
  const sweep = { identifier: 'ADEV-1270', number: 1564, headSha: SUPERSEDED_HEAD, openPrs: [superseded], mergedPrs: [] as MergedPullRequest[], contains }

  it('leaves the task alone when the marker is the head of its other open PR', () => {
    const newer = { number: 1565, headRefName: first.headRefName, headRefOid: FIRST_HEAD }
    const before = (commit: string, tip: string) => commit === tip
    expect(markerOfAnotherPr({ ...sweep, marked: FIRST_HEAD, openPrs: [superseded, newer], contains: before })).toBe(true)
  })

  it('leaves it alone when the marker is already on main', () => {
    expect(markerOfAnotherPr({ ...sweep, marked: FIRST_HEAD })).toBe(true)
  })

  it('leaves a commit pushed after the merge to the unlanded report', () => {
    expect(markerOfAnotherPr({ ...sweep, marked: PUSHED_AFTER_MERGE, mergedPrs: [first] })).toBe(true)
  })

  it('still sends back a mismatch no other PR explains (ADEV-1131)', () => {
    expect(markerOfAnotherPr({ ...sweep, marked: '9'.repeat(40), mergedPrs: [first] })).toBe(false)
    const otherTask = { number: 9, headRefName: 'agent/claude-code/ADEV-127-x', headRefOid: '9'.repeat(40) }
    expect(markerOfAnotherPr({ ...sweep, marked: '9'.repeat(40), openPrs: [superseded, otherTask] })).toBe(false)
  })

  it('still sends back a PR whose branch moved past its own marker', () => {
    const marked = '8'.repeat(40)
    const within = (commit: string, tip: string) =>
      contains(commit, tip) || (commit === marked && tip === SUPERSEDED_HEAD) || (commit === FIRST_HEAD && tip === marked)
    expect(markerOfAnotherPr({ ...sweep, marked, mergedPrs: [first], contains: within })).toBe(false)
  })
})

describe('ADEV-1273: sending unlanded work back', () => {
  const comment = unlandedMarkerComment({ sha: PUSHED_AFTER_MERGE, pr: first, identifier: 'ADEV-1270', recoveryBranch: null })

  it('names the commit, the merged PR and its branch, and carries no marker of its own', () => {
    expect(comment.startsWith(REWORK_MARKER)).toBe(true)
    expect(comment).toContain(PUSHED_AFTER_MERGE)
    expect(comment).toContain('#1565')
    expect(comment).toContain(first.headRefName)
    expect(parseBlockedConditions([{ content: comment }]).awaitingDeploy).toBeFalsy()
  })

  it('ends the handoff, so the task is told once', () => {
    expect(isAwaitingDeploy([
      { content: `AWAITING-DEPLOY: ${PUSHED_AFTER_MERGE}`, createdAt: '2026-12-26T15:58:53Z' },
      { content: comment, createdAt: '2026-12-26T16:40:00Z' },
    ])).toBe(false)
  })

  it('waits for the runner to open the PR first, and leaves reported or owner-held tasks alone', () => {
    const handoffAt = Date.parse('2026-12-26T15:58:53Z')
    const due = { handoffAt, now: handoffAt + UNLANDED_GRACE_MS, reported: false, statusRole: 'doing' }
    expect(unlandedIsDue(due)).toBe(true)
    expect(unlandedIsDue({ ...due, statusRole: 'testing' })).toBe(true)
    expect(unlandedIsDue({ ...due, now: due.now - 1 })).toBe(false)
    expect(unlandedIsDue({ ...due, reported: true })).toBe(false)
    expect(unlandedIsDue({ ...due, statusRole: 'ready' })).toBe(false)
    expect(unlandedIsDue({ ...due, handoffAt: 0 })).toBe(false)
  })
})

describe('ADEV-1273: does a marker add anything to its merged PR, asked of git', () => {
  let repo: string
  const git = (args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { cwd: repo, encoding: 'utf8', stdio: 'pipe' })
  const commit = (file: string, text: string) => {
    writeFileSync(join(repo, file), text)
    git(['add', '.'])
    git(['commit', '-qm', `${file} ${text}`])
    return git(['rev-parse', 'HEAD']).trim()
  }
  let pr: MergedPullRequest

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'marker-landing-'))
    git(['init', '-q', '-b', 'main'])
    commit('a', '1')
    git(['checkout', '-qb', 'work'])
    const head = commit('fix', '1')
    git(['checkout', '-q', 'main'])
    commit('other', '1')
    git(['merge', '-q', '--no-ff', '-m', 'merge the PR', 'work'])
    pr = { number: 1, headRefName: 'work', headRefOid: head, mergeCommit: git(['rev-parse', 'HEAD']).trim() }
    commit('later', '1')
    git(['update-ref', 'refs/remotes/origin/main', 'main'])
    git(['checkout', '-q', 'work'])
  })
  afterAll(() => rmSync(repo, { recursive: true, force: true }))

  it('a re-merge of a newer main adds nothing; a commit on top of it does', () => {
    git(['merge', '-q', '--no-ff', '-m', 're-merge main', 'main~1^1'])
    git(['merge', '-q', '--no-ff', '-m', 're-merge newer main', 'main'])
    expect(markerAddsNothing(git, git(['rev-parse', 'HEAD']).trim(), pr)).toBe(true)
    expect(markerAddsNothing(git, commit('fix', '2'), pr)).toBe(false)
  })

  it('a merge of main that also carries a hand edit adds something', () => {
    git(['checkout', '-q', '-B', 'work', pr.headRefOid])
    git(['merge', '-q', '--no-ff', '--no-commit', 'main'])
    expect(markerAddsNothing(git, commit('fix', '3'), pr)).toBe(false)
  })

  it('a commit git does not have is never "nothing"', () => {
    expect(markerAddsNothing(git, '1'.repeat(40), pr)).toBe(false)
  })
})
