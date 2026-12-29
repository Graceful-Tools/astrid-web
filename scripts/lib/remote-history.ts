/**
 * ADEV-1481: is `commit` reachable from `tip`, in a repository the ship job has no checkout of
 * (astrid-core and the sibling repos)? Asked of GitHub's compare API, once per question;
 * `origin/main` means the repository's `main`. False when the repository lacks either commit. Throws
 * when GitHub cannot say, so an outage is never read as an answer.
 */
export type RemoteContains = (commit: string, tip: string) => boolean

export function remoteContains(gh: (args: string[]) => string, repo: string): RemoteContains {
  const answers = new Map<string, boolean>()
  return (commit, tip) => {
    const range = `${commit}...${tip}`.replaceAll('origin/main', 'main')
    const known = answers.get(range)
    if (known !== undefined) return known
    let answer: boolean
    try {
      answer = ['ahead', 'identical'].includes(gh(['api', `repos/${repo}/compare/${range}`, '--jq', '.status']).trim())
    } catch (error) {
      if (!/\bHTTP (404|422)\b/.test(error instanceof Error ? error.message : String(error))) throw error
      answer = false
    }
    answers.set(range, answer)
    return answer
  }
}
