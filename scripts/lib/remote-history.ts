/**
 * ADEV-1481: questions about commits in a repository the ship job has no checkout of (astrid-core
 * and the sibling repos), asked of GitHub's compare API. `main-merge-range.ts` is the local-git half.
 * Every function throws when GitHub cannot say, so an outage is never read as an answer.
 */

interface Comparison {
  status: 'ahead' | 'behind' | 'identical' | 'diverged'
  /** More than `commits.length` when GitHub truncated the list. */
  total: number
  commits: Array<{ sha: string; parents: string[] }>
}

export interface RemoteHistory {
  /** Is `commit` reachable from `tip`? `origin/main` means the repository's `main`. */
  contains: (commit: string, tip: string) => boolean
  /**
   * Is `head` the marked commit plus nothing but merges of `main`? It does not say the merges are
   * clean: a hand edit inside one cannot be seen without a checkout, so this is never permission to land.
   */
  movedOnlyByMerges: (marked: string, head: string) => boolean
}

const COMPARISON = '{status, total: .total_commits, commits: [.commits[] | {sha, parents: [.parents[].sha]}]}'

export function remoteHistory(gh: (args: string[]) => string, repo: string): RemoteHistory {
  const read = new Map<string, Comparison | null>()
  /** `tip` against `base`; null when the repository lacks one of them or they share no history. */
  const compare = (base: string, tip: string): Comparison | null => {
    const range = `${base}...${tip}`.replaceAll('origin/main', 'main')
    const known = read.get(range)
    if (known !== undefined) return known
    let answer: Comparison | null
    try {
      answer = JSON.parse(gh(['api', `repos/${repo}/compare/${range}`, '--jq', COMPARISON])) as Comparison
    } catch (error) {
      if (!/\(HTTP (404|422)\)/.test(error instanceof Error ? error.message : String(error))) throw error
      answer = null
    }
    read.set(range, answer)
    return answer
  }
  const contains = (commit: string, tip: string) => {
    const status = compare(commit, tip)?.status
    return status === 'ahead' || status === 'identical'
  }
  /** The commits `tip` has that `main` does not. */
  const own = (tip: string) => {
    const comparison = compare('main', tip)
    if (!comparison || comparison.total > comparison.commits.length) throw new Error(`GitHub did not list every commit of ${tip.slice(0, 8)}`)
    return comparison.commits
  }
  return {
    contains,
    movedOnlyByMerges: (marked, head) => {
      if (marked === head || !contains(marked, head)) return false
      const before = new Set(own(marked).map(commit => commit.sha))
      const added = own(head).filter(commit => !before.has(commit.sha))
      // Merging a branch other than main also adds that branch's own commits, which have one parent.
      return added.length > 0 && added.every(commit => commit.parents.length > 1)
    },
  }
}
