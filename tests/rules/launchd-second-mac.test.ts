/**
 * ADEV-377: the second Mac runs the narrow Mac duties; the retired general loop cannot be
 * brought back by `install.sh` with no arguments.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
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
