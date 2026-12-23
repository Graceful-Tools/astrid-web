/**
 * ADEV-377: the second Mac runs the narrow Mac duties; the retired general loop cannot be
 * brought back by `install.sh` with no arguments.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { spawnSync } from 'child_process'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('ADEV-377 second Mac launchd setup', () => {
  it('retires the general web loop from the installer default', () => {
    const t = read('scripts/launchd/cc.astrid.fixall-web.plist.template')
    expect(t).toMatch(/^\s*install-default:\s*skip/im)
  })

  it('installs the narrow loop and the intake by default, with no hardcoded paths', () => {
    for (const n of ['fixall-mac', 'user-feedback']) {
      const t = read(`scripts/launchd/cc.astrid.${n}.plist.template`)
      expect(t).not.toMatch(/install-default:\s*skip/i)
      expect(t).toContain('__REPO_ROOT__')
      expect(t).not.toMatch(/\/Users\//)
    }
  })

  it('the narrow loop takes the shared lock, stays awake, and names only the four duties', () => {
    const s = read('scripts/fixall-mac-loop.sh')
    expect(s).toContain('scripts/fixall-session.ts acquire')
    expect(s).toContain('caffeinate')
    expect(s).toMatch(/agent-security-review/)
    expect(s).toMatch(/NEEDS-MAC/)
    expect(s).toMatch(/LONG-RUN/)
    expect(s).toMatch(/production fact/)
  })
})

describe('ADEV-1144 the narrow loop adds no load beside CI', () => {
  const busy = (ps: string) =>
    spawnSync('sh', ['-c', '. scripts/lib/runner-busy.sh; runner_worker_busy'], {
      cwd: process.cwd(),
      env: { ...process.env, FIXALL_PS_CMD: ps },
    }).status

  it('detects a Runner.Worker process and is idle without one', () => {
    expect(busy('echo /Users/x/actions-runner/bin/Runner.Worker spawnclient 1 2')).toBe(0)
    expect(busy('echo /usr/bin/zsh -l')).not.toBe(0)
  })

  it('skips the tick before minting a token or taking any lock', () => {
    const s = read('scripts/fixall-mac-loop.sh')
    const skip = s.indexOf('if runner_worker_busy')
    expect(skip).toBeGreaterThan(-1)
    expect(s).toMatch(/RESULT: SKIPPED — a GitHub Actions job/)
    expect(skip).toBeLessThan(s.indexOf('agent-gh-token.ts)'))
    expect(skip).toBeLessThan(s.indexOf('acquire --machine'))
  })

  it('keeps one trap that releases the machine lock, and tells the sweep not to build', () => {
    const s = read('scripts/fixall-mac-loop.sh')
    expect(s.match(/^trap /gm)).toHaveLength(1)
    expect(s).toContain('release --machine')
    expect(s).toMatch(/Do not run npm run predeploy or build:next/)
  })
})
