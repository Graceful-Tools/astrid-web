// @vitest-environment node
// ADEV-543: check:test-clock must fail a test that hardcodes a date without pinning the clock.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const repo = path.resolve(__dirname, '../..')
const dir = mkdtempSync(path.join(tmpdir(), 'test-clock-'))

function run(body: string) {
  writeFileSync(path.join(dir, 'fixture.test.ts'), body)
  try {
    execFileSync('npx', ['tsx', 'scripts/check-test-clock.ts'], {
      cwd: repo,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, TEST_CLOCK_EXTRA_DIR: dir },
    })
    return ''
  } catch (e) {
    const err = e as { stderr?: string; stdout?: string }
    return `${err.stderr ?? ''}${err.stdout ?? ''}`
  }
}

describe('check-test-clock (ADEV-543)', () => {
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('flags a literal-year date with no pinned clock', () => {
    expect(run(`const due = new Date('2026-03-01')\n`)).toContain('fixture.test.ts:1')
  })

  it('flags Date.now() inside an assertion', () => {
    expect(run(`expect(task.at).toBeLessThan(Date.now())\n`)).toContain('fixture.test.ts:1')
  })

  it('passes when the file pins the clock', () => {
    expect(run(`vi.setSystemTime(new Date('2026-03-01'))\nconst due = new Date('2026-03-02')\n`)).toBe('')
  })

  it('passes a file with no clock use', () => {
    expect(run(`const ok = 1\n`)).toBe('')
  })
})
