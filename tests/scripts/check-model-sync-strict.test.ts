/**
 * check:model-sync --strict must FAIL when it cannot verify (task 1985804a).
 *
 * The check had run as a permanent no-op in CI: no token was mapped into the
 * step's env, every run took the "UNVERIFIED — skipping" path, and exit 0
 * rendered as a passing gate in both deployment workflows. --strict turns
 * every skip path into a failure so CI regresses loudly (not silently) the
 * moment the token goes missing again. The default (non-strict) behavior is
 * unchanged so local runs without a token stay a choice, not an error.
 */
import { describe, it, expect } from 'vitest'
import path from 'path'
import { pathToFileURL } from 'url'
import { runTsxSync } from '../helpers/tsx-spawn'

const SCRIPT = path.join(process.cwd(), 'scripts', 'check-model-sync.ts')

// No GitHub token of any spelling reaches the child.
const tokenlessEnv = { ...process.env }
delete tokenlessEnv.ASTRID_IOS_GITHUB_TOKEN
delete tokenlessEnv.GITHUB_TOKEN
delete tokenlessEnv.GH_TOKEN

const run = (...args: string[]) =>
  runTsxSync([SCRIPT, ...args], {
    env: tokenlessEnv,
    encoding: 'utf8',
    timeout: 60_000,
  })

// Each test cold-starts `npx tsx` (~7s on an idle machine). The 15s default
// timed out under full-suite load (AWTD-1051) while the child still had its
// own 60s budget, so the test now waits as long as the spawn does.
describe('check-model-sync --strict (task 1985804a)', { timeout: 60_000 }, () => {
  it('exits 1 when it cannot verify under --strict', () => {
    const result = run('--strict')
    expect(result.stdout).toContain('UNVERIFIED')
    expect(result.status).toBe(1)
  })

  it('still exits 0 on the tokenless skip without --strict', () => {
    const result = run()
    expect(result.stdout).toContain('UNVERIFIED')
    expect(result.status).toBe(0)
  })
})

/**
 * One GitHub 503 failed the Quality Gates of a production deploy (run 51982142255): each
 * request was made once, and --strict rightly refuses an unverified check. A passing failure
 * is retried; a definite answer (404, 401, 403) and a lasting outage still fail.
 */
describe('check-model-sync retries GitHub (ADEV-1274)', { timeout: 60_000 }, () => {
  const STUB = pathToFileURL(path.join(process.cwd(), 'tests', 'helpers', 'stub-github-fetch.mjs')).href

  const runStubbed = (answers: { STUB_TREE?: string; STUB_SWIFT?: string }) => {
    const result = runTsxSync([SCRIPT, '--strict'], {
      env: {
        ...tokenlessEnv,
        ...answers,
        GITHUB_TOKEN: 'stub',
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import ${STUB}`.trim(),
      },
      encoding: 'utf8',
      timeout: 60_000,
    })
    const requests = (kind: string) => result.stdout.split(`[stub] ${kind} `).length - 1
    return { status: result.status, stdout: result.stdout, tree: requests('tree'), swift: requests('swift') }
  }

  it.each([
    { name: 'a 503 on Task.swift', answers: { STUB_SWIFT: '503,200' }, tree: 1, swift: 2 },
    { name: 'a 503 on the file list', answers: { STUB_TREE: '503,200' }, tree: 2, swift: 1 },
    { name: 'a 429', answers: { STUB_SWIFT: '429,200' }, tree: 1, swift: 2 },
    { name: 'a network error', answers: { STUB_SWIFT: 'network,200' }, tree: 1, swift: 2 },
    { name: 'a response cut off mid-body', answers: { STUB_SWIFT: 'cut,200' }, tree: 1, swift: 2 },
  ])('passes under --strict when $name is followed by a 200', ({ answers, tree, swift }) => {
    const result = runStubbed(answers)
    expect(result.stdout).toContain('Model sync check PASSED')
    expect(result.status).toBe(0)
    expect([result.tree, result.swift]).toEqual([tree, swift])
  })

  it.each(['503', 'network'])('still fails under --strict when every try is %s', (answer) => {
    const result = runStubbed({ STUB_SWIFT: answer })
    expect(result.stdout).toContain('UNVERIFIED')
    expect(result.status).toBe(1)
    expect(result.swift).toBe(4)
  })

  it.each(['404', '401', '403'])('fails at once on %s, without a retry', (answer) => {
    const result = runStubbed({ STUB_SWIFT: answer })
    expect(result.stdout).toContain(`HTTP ${answer}`)
    expect(result.status).toBe(1)
    expect(result.swift).toBe(1)
  })
})
