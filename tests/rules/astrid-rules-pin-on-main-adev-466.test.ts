/**
 * ADEV-466 — a re-pin must refuse a core commit that is not on core's origin/main.
 *
 * Web #1106 pinned packages/astrid-rules/REVISION to a commit that lived only on an unmerged
 * core branch, so core's `check-pins` failed. `scripts/build-astrid-rules.sh --rev` now asks
 * the same question `check-pins` does (`merge-base --is-ancestor <rev> origin/main`) before it
 * builds anything.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFileSync, spawnSync } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim()

let root: string
let clone: string
let onMain: string
let offMain: string

const repin = (rev: string) =>
  spawnSync('bash', ['scripts/build-astrid-rules.sh', '--rev', rev, '--core', clone], {
    cwd: process.cwd(),
    encoding: 'utf8',
  })

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'pin-on-main-adev-466-'))
  const origin = join(root, 'origin.git')
  clone = join(root, 'core')
  git(root, 'init', '--bare', '-b', 'main', origin)
  git(root, 'clone', '--quiet', origin, clone)
  writeFileSync(join(clone, 'a.txt'), 'a')
  git(clone, 'add', '.')
  git(clone, 'commit', '-m', 'on main')
  git(clone, 'push', '--quiet', 'origin', 'HEAD:main')
  onMain = git(clone, 'rev-parse', 'HEAD')
  git(clone, 'checkout', '--quiet', '-b', 'unmerged')
  writeFileSync(join(clone, 'b.txt'), 'b')
  git(clone, 'add', '.')
  git(clone, 'commit', '-m', 'only on a branch')
  offMain = git(clone, 'rev-parse', 'HEAD')
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('re-pin refuses a core rev that is not on origin/main (ADEV-466)', () => {
  it('refuses a commit only on an unmerged branch, naming the rev', () => {
    const run = repin(offMain)
    expect(run.status).not.toBe(0)
    expect(run.stderr).toContain('not on astrid-core origin/main')
    expect(run.stderr).toContain(offMain)
  })

  it('does not refuse a commit on origin/main for that reason', () => {
    const run = repin(onMain)
    expect(run.stderr).not.toContain('not on astrid-core origin/main')
  })
})
