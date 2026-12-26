/**
 * Which commit answers for a task's `AWAITING-DEPLOY: <sha>` when that sha is not on `main`.
 *
 * ADEV-875: a run whose PR merged mid-run posts a re-merge of `main` that never lands, so the
 * PR's merge commit stands in for it. ADEV-1273: that stand-in was taken for ANY marker of a task
 * with a merged PR, so ADEV-1270 was reported live twice while its newer commit was on an open PR,
 * then on no PR at all. A merged PR now answers only for a marker that adds nothing to it.
 */

import { isAwaitingDeployLane } from '@/lib/ready-queue-scope'
import { onlyMainMergesSince } from './cloud-handoff'
import { REWORK_MARKER } from './doing-release'

/** An open PR, as far as a marker is concerned. */
export interface PullRequestHead {
  number: number
  headRefName: string
  headRefOid?: string
}

/** A merged PR as `gh pr list --state merged` reports it (mergeCommit flattened to its oid). */
export interface MergedPullRequest extends PullRequestHead {
  headRefOid: string
  mergeCommit: string | null
}

/** `git merge-base --is-ancestor <commit> <tip>`. */
type Contains = (commit: string, tip: string) => boolean

export type MarkerLanding =
  /** On main: the marker itself, or the merge commit standing in for it. */
  | { state: 'landed'; sha: string }
  /** Not on main yet, and nothing is known to be wrong. */
  | { state: 'waiting' }
  /** Its task's PR `pr` merged without it, and no open PR carries it. */
  | { state: 'unlanded'; pr: MergedPullRequest }

/** The branch ends in the task id (`…/ADEV-838` or `…/ADEV-838-slug`), never a longer number. */
function branchNamesTask(branch: string, identifier: string): boolean {
  const name = branch.toLowerCase()
  const key = `/${identifier.toLowerCase()}`
  const at = name.lastIndexOf(key)
  if (at < 0) return false
  const rest = name.slice(at + key.length)
  return rest === '' || rest.startsWith('-')
}

/** Markers may be short (7–40 hex). */
const isHead = (marked: string, pr: PullRequestHead) => Boolean(pr.headRefOid?.startsWith(marked.toLowerCase()))

const landedPrsOf = (identifier: string, prs: MergedPullRequest[], contains: Contains) =>
  prs.filter(pr => pr.mergeCommit && branchNamesTask(pr.headRefName, identifier) && contains(pr.headRefOid, 'origin/main'))

export function markerLanding(input: {
  sha: string
  identifier?: string | null
  /** Null when the open PRs could not be read: then nothing is called unlanded. */
  openPrs: PullRequestHead[] | null
  mergedPrs: MergedPullRequest[]
  contains: Contains
  addsNothing: (marker: string, pr: MergedPullRequest) => boolean
}): MarkerLanding {
  const { sha, identifier, openPrs, mergedPrs, contains } = input
  if (contains(sha, 'origin/main')) return { state: 'landed', sha }
  if (!identifier || !openPrs) return { state: 'waiting' }
  if (openPrs.some(pr => isHead(sha, pr) ||
    (pr.headRefOid && branchNamesTask(pr.headRefName, identifier) && contains(sha, pr.headRefOid)))) return { state: 'waiting' }
  // Its own PR merged after this checkout last fetched main: the next tick sees it there.
  if (mergedPrs.some(pr => isHead(sha, pr))) return { state: 'waiting' }
  const landed = landedPrsOf(identifier, mergedPrs, contains)
  if (!landed.length) return { state: 'waiting' }
  const same = landed.find(pr => input.addsNothing(sha, pr))
  if (same) return { state: 'landed', sha: same.mergeCommit! }
  return { state: 'unlanded', pr: landed.find(pr => contains(pr.headRefOid, sha)) ?? landed[0] }
}

/**
 * Does `marker` hold no change the merged PR lacks? Either every commit it has beyond the PR's head
 * and `main` is a clean merge of `main`, or merging it into the PR's merge commit changes no file.
 * `git` throws on a non-zero exit; a question git cannot answer is "no".
 */
export function markerAddsNothing(git: (args: string[]) => string, marker: string, pr: MergedPullRequest): boolean {
  const ask = <T>(question: () => T): T | null => {
    try { return question() } catch { return null }
  }
  // Exits 1 on conflicts, which is not a clean merge.
  const mergedTree = (ours: string, theirs: string) =>
    ask(() => git(['merge-tree', '--write-tree', '--no-messages', ours, theirs]).trim().split('\n')[0])
  const treeOf = (commit: string) => ask(() => git(['rev-parse', '--verify', `${commit}^{tree}`]).trim())
  const sameTree = (a: string | null, b: string | null) => a !== null && a === b

  if (pr.mergeCommit && sameTree(mergedTree(pr.mergeCommit, marker), treeOf(pr.mergeCommit))) return true
  const extra = ask(() => git(['rev-list', '--parents', marker, `^${pr.headRefOid}`, '^origin/main'])
    .split('\n').filter(Boolean)
    .map(line => { const [sha, ...parents] = line.trim().split(/\s+/); return { sha, parents } }))
  return onlyMainMergesSince(
    extra ?? [],
    sha => ask(() => git(['merge-base', '--is-ancestor', sha, 'origin/main'])) !== null,
    ({ sha, parents }) => parents.length === 2 && sameTree(mergedTree(parents[0], parents[1]), treeOf(sha!)),
  )
}

/**
 * Is the marker that does not name this open PR's head another PR's business? Then the task must
 * not be sent back over this PR: #1564, superseded but open, sent ADEV-1270 back four times.
 * A commit pushed after its PR merged is reported by the unlanded path instead.
 */
export function markerOfAnotherPr(input: {
  marked: string
  identifier?: string | null
  number: number
  headSha: string
  openPrs: PullRequestHead[]
  mergedPrs: MergedPullRequest[]
  contains: Contains
}): boolean {
  const { marked, identifier, contains } = input
  if (contains(marked, 'origin/main')) return true
  if (!identifier) return false
  if (input.openPrs.some(pr => pr.number !== input.number && branchNamesTask(pr.headRefName, identifier) && isHead(marked, pr))) return true
  // This PR has moved past its own marker.
  if (contains(marked, input.headSha)) return false
  return landedPrsOf(identifier, input.mergedPrs, contains).some(pr => contains(pr.headRefOid, marked))
}

/** The runner opens a PR after the marker is posted, so a fresh marker with no PR is not lost work. */
export const UNLANDED_GRACE_MS = 30 * 60_000

/** Send unlanded work back now? Not a task already reported live, nor one its owner holds in Ready. */
export function unlandedIsDue(input: {
  handoffAt: number
  now: number
  reported?: boolean
  statusRole?: string | null
}): boolean {
  return !input.reported && isAwaitingDeployLane({ statusRole: input.statusRole }) &&
    input.handoffAt > 0 && input.now - input.handoffAt >= UNLANDED_GRACE_MS
}

/** Opens with REWORK_MARKER, so it ends the handoff and the task is told once. */
export function unlandedMarkerComment(input: {
  sha: string
  pr: MergedPullRequest
  identifier?: string | null
  recoveryBranch?: string | null
}): string {
  const { sha, pr } = input
  return [
    `${REWORK_MARKER}: commit \`${sha}\` has not landed. PR #${pr.number} merged without it, and no open PR carries it.`,
    '',
    `It was handed off after \`${pr.headRefName}\` had merged, so waiting will not ship it.` +
      (input.recoveryBranch ? ` The runner saved it on \`${input.recoveryBranch}\`.` : ''),
    `1. Put that commit's changes on a fresh branch from \`origin/main\`, named \`agent/<agent>/${input.identifier ?? '<task key>'}-<slug>\`.`,
    '2. Run the gates, push, and open a new PR.',
    '3. End the report with a fresh `AWAITING-DEPLOY: <new head sha>`. If the changes are already on `main`, name that commit instead.',
    '',
    'Moved back to Ready, still assigned, so the next run picks it up.',
  ].join('\n')
}
