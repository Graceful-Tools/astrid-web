/**
 * ADEV-377: the second Mac runs the narrow Mac duties; the retired general loop cannot be
 * brought back by `install.sh` with no arguments.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { spawnSync } from 'child_process'
import { join } from 'path'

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

describe('ADEV-1144 the Mac loop stays off a busy CI machine', () => {
  const busy = join(process.cwd(), 'scripts/mac-ci-busy.sh')
  const run = (pgrep: string) =>
    spawnSync('sh', [busy], { env: { ...process.env, FIXALL_CI_PGREP: pgrep }, encoding: 'utf8' })

  it('reports busy (exit 0) while a Runner.Worker is running', () => {
    const r = run('true')
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/Runner\.Worker/)
  })

  it('reports free (exit 1) when none is', () => {
    expect(run('false').status).toBe(1)
  })

  it('the loop skips with a RESULT: SKIPPED line before it takes any lock', () => {
    const s = read('scripts/fixall-mac-loop.sh')
    const check = s.indexOf('scripts/mac-ci-busy.sh')
    expect(check).toBeGreaterThan(-1)
    expect(s.slice(check, check + 200)).toMatch(/RESULT: SKIPPED/)
    expect(check).toBeLessThan(s.indexOf('acquire --machine'))
  })

  it('the last trap releases the machine lock too, and the sweep lands with no local gate', () => {
    const s = read('scripts/fixall-mac-loop.sh')
    const traps = s.split('\n').filter(l => /^trap /.test(l))
    expect(traps[traps.length - 1]).toContain('release --machine')
    expect(s).toContain('fixall:land-reviewed:remote')
    const pkg = JSON.parse(read('package.json')).scripts
    expect(pkg['fixall:land-reviewed:remote']).not.toContain('--gate')
    expect(pkg['fixall:land-reviewed']).toContain('--gate')
  })

  it('dropping the local gate is safe: the deploy workflow gates the merged ref itself (ADEV-1144)', () => {
    const wf = read('.github/workflows/production-deployment.yml')
    // deploy-production only runs once quality-gates passed (or skip_tests is set)...
    expect(wf).toMatch(/needs: \[quality-gates, database-migration\]/)
    expect(wf).toContain("needs.quality-gates.outputs.quality-passed == 'true' || inputs.skip_tests")
    // ...and the lander always dispatches with skip_tests=false.
    expect(read('scripts/land-and-deploy.ts')).toContain("'skip_tests=false'")
  })
})
