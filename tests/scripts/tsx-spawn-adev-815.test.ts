/**
 * ADEV-815 (task e4d3f698): script tests spawned a bare `npx` with no shell. On Windows
 * `npx` is a `.cmd` shim, and since the CVE-2024-27980 fix Node will not run one without a
 * shell, so the spawn failed with ENOENT (or ran nothing and returned empty stdout).
 *
 * `tsxCommand` runs tsx through the running Node binary and tsx's own CLI entry instead, which
 * needs no shim and no shell on any platform. The second test keeps the five call sites on it.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { runTsxSync, tsxCommand } from '../helpers/tsx-spawn'

describe('tsxCommand (ADEV-815)', () => {
  it('spawns the Node binary with tsx\'s CLI entry, never a bare npx', () => {
    const { command, args } = tsxCommand(['scripts/x.ts', '--flag'])
    expect(command).toBe(process.execPath)
    expect(command).not.toMatch(/^npx(\.cmd)?$/)
    expect(path.isAbsolute(args[0])).toBe(true)
    expect(args[0]).toMatch(/tsx[\\/]dist[\\/]cli\.mjs$/)
    expect(args.slice(1)).toEqual(['scripts/x.ts', '--flag'])
  })

  it('runs a script and returns its stdout without a shell', () => {
    const res = runTsxSync(['-e', 'console.log("adev-815 " + (1 + 1))'], { encoding: 'utf8' })
    expect(res.error).toBeUndefined()
    expect(res.status).toBe(0)
    expect(res.stdout).toContain('adev-815 2')
  }, 30_000)

  it.each([
    'tests/scripts/check-model-sync-strict.test.ts',
    'tests/scripts/check-test-clock-adev-543.test.ts',
    'tests/scripts/check-test-risk-controls.test.ts',
    'tests/scripts/check-unimported-well-known.test.ts',
    'tests/scripts/fixall-machine-lock.test.ts',
  ])('%s does not spawn a bare npx', (file) => {
    const source = readFileSync(path.resolve(file), 'utf8')
    expect(source).not.toMatch(/(execFileSync|spawnSync|execFile|spawn)\(\s*['"]npx['"]/)
  })
})
