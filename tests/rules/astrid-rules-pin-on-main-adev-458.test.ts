/**
 * ADEV-458 — web pinned astrid-rules at a core commit that was never merged.
 *
 * On 2026-11-29 `packages/astrid-rules/REVISION` named a commit from an open astrid-core PR. Core's
 * `check-pins` then failed every core PR on web's row, and `consumers-follow-pins` said the table
 * was level, because it only follows pins along main. The re-pin script now refuses a revision
 * that is not on the core checkout's origin/main.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFileSync, spawnSync } from 'child_process'
import { mkdtempSync, rmSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const script = join(process.cwd(), 'scripts/build-astrid-rules.sh')
const revisionFile = join(process.cwd(), 'packages/astrid-rules/REVISION')

let dir: string
let core: string
let onMain: string
let offMain: string

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
}
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: gitEnv }).trim()

const repin = (rev: string) =>
  spawnSync('bash', [script, '--rev', rev, '--core', core], { encoding: 'utf8' })

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'adev-458-'))
  const origin = join(dir, 'origin.git')
  core = join(dir, 'astrid-core')
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin)
  git(dir, 'clone', '-q', origin, core)
  git(core, 'checkout', '-q', '-B', 'main')
  git(core, 'commit', '-q', '--allow-empty', '-m', 'merged')
  onMain = git(core, 'rev-parse', 'HEAD')
  git(core, 'push', '-q', 'origin', 'main')
  git(core, 'checkout', '-q', '-b', 'open-pr')
  git(core, 'commit', '-q', '--allow-empty', '-m', 'not merged')
  offMain = git(core, 'rev-parse', 'HEAD')
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('build-astrid-rules.sh pins only merged core commits (ADEV-458)', () => {
  it('refuses a commit that is not on origin/main, and leaves REVISION alone', () => {
    const before = readFileSync(revisionFile, 'utf8')
    const run = repin(offMain)
    expect(run.status).toBe(1)
    expect(run.stderr).toContain(`astrid-core ${offMain} is not on origin/main`)
    expect(readFileSync(revisionFile, 'utf8')).toBe(before)
  })

  it('lets a commit on origin/main past the check', () => {
    const before = readFileSync(revisionFile, 'utf8')
    // The throwaway core has no build script, so the build itself fails after the check.
    const run = repin(onMain)
    expect(run.stderr).not.toContain('is not on origin/main')
    expect(readFileSync(revisionFile, 'utf8')).toBe(before)
  })
})
