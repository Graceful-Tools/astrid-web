/**
 * ADEV-1275: the git half of "did only a merge of main move this head?" (ADEV-482). It lives
 * apart from `land-and-deploy.ts`, which runs on import, so a test can drive it on a real repo.
 * `git` runs one git command and returns its stdout, and throws when git exits non-zero.
 */
import { onlyMainMergesSince } from './cloud-handoff'

export type Git = (args: string[]) => string

export interface RangeCommit {
  sha: string
  parents: string[]
}

/**
 * The commits `head` adds to `base` that are not on origin/main, with their parents. Without
 * `^origin/main` the range also lists the ordinary commits a merge brought in from main, and one
 * of those made every handoff stale (ADEV-1275). An outdated origin/main only leaves more in.
 */
export function ownCommitsSince(git: Git, base: string, head: string): RangeCommit[] {
  return git(['rev-list', '--parents', head, `^${base}`, '^origin/main']).split('\n').filter(Boolean)
    .map(line => { const [sha, ...parents] = line.trim().split(/\s+/); return { sha, parents } })
}

/** Is `sha` an ancestor of `of`? False when git cannot say. */
export function isAncestor(git: Git, sha: string, of: string): boolean {
  try {
    git(['merge-base', '--is-ancestor', sha, of])
    return true
  } catch {
    return false
  }
}

/**
 * ADEV-482: does this merge commit's tree equal what git makes of its parents by itself? A
 * conflicted or hand-edited merge is not. False when git cannot say.
 */
export function isCleanMerge(git: Git, commit: { sha?: string; parents: string[] }): boolean {
  if (!commit.sha || commit.parents.length !== 2) return false
  try {
    const auto = git(['merge-tree', '--write-tree', '--no-messages', ...commit.parents]).trim().split('\n')[0]
    return auto === git(['rev-parse', `${commit.sha}^{tree}`]).trim()
  } catch {
    return false // merge-tree exits 1 on conflicts
  }
}

/** ADEV-482: is `head` the marked sha plus only clean merges of origin/main? False when git cannot say. */
export function movedOnlyByMainMerge(git: Git, marked: string, head: string): boolean {
  if (!/^[0-9a-f]{40}$/.test(marked) || !isAncestor(git, marked, head)) return false
  try {
    return onlyMainMergesSince(
      ownCommitsSince(git, marked, head),
      sha => isAncestor(git, sha, 'origin/main'),
      commit => isCleanMerge(git, commit),
    )
  } catch {
    return false
  }
}
