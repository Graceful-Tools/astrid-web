import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { movedOnlyByMainMerge } from '@/scripts/lib/main-merge-range'

// Regression for ADEV-1275, on a real repo: the unit tests in cloud-handoff.test.ts hand the rule
// a list of commits, so they never saw that git's range also held main's own commits.
describe('ADEV-1275: a handoff survives a plain merge of main', () => {
  let repo: string
  let marked: string

  const git = (args: string[]) => execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    stdio: 'pipe',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  })
  const head = () => git(['rev-parse', 'HEAD']).trim()
  const commit = (file: string, content: string) => {
    writeFileSync(join(repo, file), content)
    git(['add', '-A'])
    git(['commit', '-q', '-m', `${file}: ${content}`])
    return head()
  }
  /** Ordinary commits land on main, and origin/main follows. */
  const mainMoves = (...commits: Array<[file: string, content: string]>) => {
    git(['checkout', '-q', 'main'])
    commits.forEach(([file, content]) => commit(file, content))
    git(['update-ref', 'refs/remotes/origin/main', 'main'])
    git(['checkout', '-q', 'task'])
  }
  const mergeMain = () => {
    git(['merge', '-q', '--no-ff', '--no-edit', 'origin/main'])
    return head()
  }

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'main-merge-range-'))
    git(['init', '-q', '-b', 'main'])
    commit('shared.txt', 'base')
    git(['update-ref', 'refs/remotes/origin/main', 'main'])
    git(['checkout', '-q', '-b', 'task'])
    marked = commit('task.txt', 'the reviewed work')
  })
  afterEach(() => rmSync(repo, { recursive: true, force: true }))

  it('accepts a clean merge that brings in ordinary commits from main', () => {
    mainMoves(['a.txt', 'one'], ['b.txt', 'two'])
    expect(movedOnlyByMainMerge(git, marked, mergeMain())).toBe(true)
  })

  it('accepts a second clean merge after main moved again', () => {
    mainMoves(['a.txt', 'one'])
    mergeMain()
    mainMoves(['b.txt', 'two'])
    expect(movedOnlyByMainMerge(git, marked, mergeMain())).toBe(true)
  })

  it('refuses a merge of main that carries a hand edit', () => {
    mainMoves(['a.txt', 'one'])
    git(['merge', '-q', '--no-ff', '--no-commit', 'origin/main'])
    writeFileSync(join(repo, 'task.txt'), 'slipped into the merge')
    git(['add', '-A'])
    git(['commit', '-q', '-m', 'Merge main'])
    expect(movedOnlyByMainMerge(git, marked, head())).toBe(false)
  })

  it('refuses a merge of main whose conflict was resolved by hand', () => {
    marked = commit('shared.txt', 'the task says this')
    mainMoves(['shared.txt', 'main says that'])
    expect(() => mergeMain()).toThrow()
    writeFileSync(join(repo, 'shared.txt'), 'resolved by hand')
    git(['add', '-A'])
    git(['commit', '-q', '-m', 'Merge main'])
    expect(movedOnlyByMainMerge(git, marked, head())).toBe(false)
  })

  it('refuses new work on the branch, before or after a clean merge', () => {
    mainMoves(['a.txt', 'one'])
    commit('extra.txt', 'not in the handoff')
    expect(movedOnlyByMainMerge(git, marked, mergeMain())).toBe(false)

    git(['reset', '-q', '--hard', marked])
    mergeMain()
    expect(movedOnlyByMainMerge(git, marked, commit('extra.txt', 'not in the handoff'))).toBe(false)
  })

  it('refuses a clean merge of a branch that is not on main', () => {
    git(['checkout', '-q', '-b', 'other', 'main'])
    commit('other.txt', 'nobody reviewed this')
    git(['checkout', '-q', 'task'])
    git(['merge', '-q', '--no-ff', '--no-edit', 'other'])
    expect(movedOnlyByMainMerge(git, marked, head())).toBe(false)
  })

  it('refuses a head that does not contain the handoff, a short sha, and an unknown one', () => {
    mainMoves(['a.txt', 'one'])
    const merged = mergeMain()
    expect(movedOnlyByMainMerge(git, marked, git(['rev-parse', 'main']).trim())).toBe(false)
    expect(movedOnlyByMainMerge(git, marked.slice(0, 8), merged)).toBe(false)
    expect(movedOnlyByMainMerge(git, 'f'.repeat(40), merged)).toBe(false)
  })
})
