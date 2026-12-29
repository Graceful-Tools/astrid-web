import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { siblingMainMerge, type GitIn } from '@/scripts/lib/sibling-main-merge'

// On real repositories: the "sibling" is a local one, fetched as the ship job fetches GitHub's.
describe('ADEV-1482: a clean merge of main is proven without a checkout', () => {
  let sibling: string
  let marked: string
  const log = vi.fn()

  const gitIn: GitIn = (args, cwd, env) => execFileSync('git', args, {
    cwd,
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
      ...env,
    },
  })
  const git = (...args: string[]) => gitIn(args, sibling, {})
  const head = () => git('rev-parse', 'HEAD').trim()
  const commit = (file: string, content: string) => {
    writeFileSync(join(sibling, file), content)
    git('add', '-A')
    git('commit', '-q', '-m', file)
    return head()
  }
  const mainMoves = () => {
    git('checkout', '-q', 'main')
    commit('main.txt', 'main moved')
    git('checkout', '-q', 'task')
  }
  /** Land the task branch as the ship bot does, and return the merge commit. */
  const land = () => {
    git('checkout', '-q', 'main')
    git('merge', '-q', '--no-ff', '--no-edit', 'task')
    return head()
  }
  const check = (git = gitIn) => siblingMainMerge({ repo: 'o/sibling', url: sibling, git, log })

  beforeEach(() => {
    log.mockClear()
    sibling = mkdtempSync(join(tmpdir(), 'sibling-'))
    git('init', '-q', '-b', 'main')
    git('config', 'uploadpack.allowAnySHA1InWant', 'true')
    commit('shared.txt', 'base')
    git('checkout', '-q', '-b', 'task')
    marked = commit('task.txt', 'the reviewed work')
    mainMoves()
  })
  afterEach(() => rmSync(sibling, { recursive: true, force: true }))

  it('accepts a clean merge, before and after the PR lands', () => {
    git('merge', '-q', '--no-ff', '--no-edit', 'main')
    const moved = head()
    expect(check()(marked, moved)).toBe(true)
    expect(check()(marked, moved, land())).toBe(true)
    expect(log).not.toHaveBeenCalled()
  })

  it('refuses a merge that carries a hand edit, before and after the PR lands', () => {
    git('merge', '-q', '--no-ff', '--no-commit', 'main')
    const moved = commit('task.txt', 'slipped into the merge')
    expect(check()(marked, moved)).toBe(false)
    expect(check().unknown(marked, moved)).toBe(false)
    expect(check()(marked, moved, land())).toBe(false)
  })

  it('refuses new work on the branch, before and after the PR lands', () => {
    const moved = commit('extra.txt', 'not in the handoff')
    expect(check()(marked, moved)).toBe(false)
    expect(check()(marked, moved, land())).toBe(false)
  })

  it('refuses, and says so, when the repository cannot be read', () => {
    const unreachable = siblingMainMerge({ repo: 'o/sibling', url: join(sibling, 'nowhere'), git: gitIn, log })
    expect(unreachable(marked, 'a'.repeat(40))).toBe(false)
    // ADEV-1481: not a "no", so nobody is told their handoff is stale.
    expect(unreachable.unknown(marked, 'a'.repeat(40))).toBe(true)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('o/sibling: could not check whether aaaaaaaa only merged main'))
  })

  it('fetches once per question, and not at all when there is nothing to ask', () => {
    git('merge', '-q', '--no-ff', '--no-edit', 'main')
    const counted = vi.fn(gitIn)
    const ask = check(counted)
    ask(marked, marked)
    ask(marked.slice(0, 8), head())
    expect(counted).not.toHaveBeenCalled()
    ask(marked, head())
    ask(marked, head())
    expect(counted.mock.calls.filter(([args]) => args[0] === 'fetch')).toHaveLength(1)
  })
})
