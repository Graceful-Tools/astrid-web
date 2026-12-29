/**
 * ADEV-1482: "did only a merge of main move this head?" for a repository the ship job has not
 * checked out (astrid-core and the sibling repos).
 *
 * GitHub's API lists a merge's parents but not whether somebody edited the result, so the proof needs
 * git. The commits are fetched into a temporary bare repository and put to the rule web uses
 * (`movedOnlyByMainMerge`). Nothing is checked out and no code from the PR runs.
 */
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { movedOnlyByMainMerge, type Git } from './main-merge-range'

/** Runs git in `cwd` with `env` added to the caller's own. Throws when git exits non-zero. */
export type GitIn = (args: string[], cwd: string, env: Record<string, string>) => string

/**
 * Is `head` the marked commit plus only clean merges of main? `mergedAs` is the commit that landed
 * the PR, when it has: main then holds the head itself, so main is read as it stood just before.
 */
export type SiblingMainMerge = (marked: string, head: string, mergedAs?: string) => boolean

const FULL_SHA = /^[0-9a-f]{40}$/

/** gh answers for the token in GH_TOKEN, so the token is never in a URL, an argument or a file. */
const GH_CREDENTIALS = {
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'credential.helper',
  GIT_CONFIG_VALUE_0: '',
  GIT_CONFIG_KEY_1: 'credential.helper',
  GIT_CONFIG_VALUE_1: '!gh auth git-credential',
  GIT_TERMINAL_PROMPT: '0',
}

/**
 * Each question is answered once, so ask freely. False, with a log line, when git cannot say;
 * `unknown` then tells that apart from a "no" (ADEV-1481).
 */
export function siblingMainMerge(input: {
  repo: string
  git: GitIn
  log: (line: string) => void
  /** Where to fetch from. Omitted: the repository on GitHub. */
  url?: string
}): SiblingMainMerge & { unknown: (marked: string, head: string) => boolean } {
  const { repo, git, log, url = `https://github.com/${repo}.git` } = input
  const answers = new Map<string, boolean>()
  const unanswered = new Set<string>()
  const keyOf = (marked: string, head: string, mergedAs?: string) => [marked, head, mergedAs].join(' ')

  const ask: SiblingMainMerge = (marked, head, mergedAs) => {
    const dir = mkdtempSync(join(tmpdir(), 'ship-main-merge-'))
    const here: Git = args => git(args, dir, GH_CREDENTIALS)
    try {
      here(['init', '--quiet', '--bare'])
      here(['fetch', '--quiet', '--no-tags', url, '+refs/heads/main:refs/remotes/origin/main', head])
      if (mergedAs) here(['update-ref', 'refs/remotes/origin/main', `${mergedAs}^1`])
      return movedOnlyByMainMerge(here, marked, head)
    } catch (error) {
      log(`  ⚠️  ${repo}: could not check whether ${head.slice(0, 8)} only merged main (${(error as Error).message.split('\n')[0]})`)
      unanswered.add(keyOf(marked, head, mergedAs))
      return false
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  const movedByMain: SiblingMainMerge = (marked, head, mergedAs) => {
    if (marked === head || ![marked, head, ...(mergedAs ? [mergedAs] : [])].every(sha => FULL_SHA.test(sha))) return false
    const key = keyOf(marked, head, mergedAs)
    const answer = answers.get(key) ?? ask(marked, head, mergedAs)
    answers.set(key, answer)
    return answer
  }
  return Object.assign(movedByMain, {
    unknown: (marked: string, head: string) => !movedByMain(marked, head) && unanswered.has(keyOf(marked, head)),
  })
}
