#!/usr/bin/env tsx
/**
 * check:test-clock — a test that hardcodes a calendar date, or asserts on the wall clock,
 * must pin the clock (ADEV-544, from the ADEV-543 session audit).
 *
 * Two fixes in 14 days were the same bug: ADEV-485 (Done-column tests failed on Monday
 * mornings) and ADEV-519 (a fixed due date went by). Each cost an agent run and a red CI on
 * unrelated PRs.
 *
 * Flagged, in a test file with no `useFakeTimers` / `setSystemTime` / `page.clock` / `mockdate`:
 *   - a date built from a literal year: `new Date('2026-…')`, `new Date(2026, …)`, `Date.UTC(2026, …)`
 *   - `new Date()` or `Date.now()` on an `expect(` line
 *
 * It ratchets: `scripts/test-clock-baseline.json` lists today's offenders. A file in the
 * baseline may not gain offences, and a fixed file must leave the baseline (the check says
 * so), so the list only shrinks. `--update-baseline` rewrites it.
 *
 * TEST_CLOCK_EXTRA_DIR scans one more folder (its own test writes fixtures there).
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { globSync } from 'glob'
import { toPosixPath } from './lib/posix-path'

export const BASELINE_PATH = path.join(__dirname, 'test-clock-baseline.json')

const PINNED = /useFakeTimers|setSystemTime|page\.clock|mockdate|MockDate/
const LITERAL_YEAR = /new Date\(\s*['"`]?20\d\d|Date\.UTC\(\s*20\d\d/
const WALL_CLOCK_ASSERT = /expect\(.*(new Date\(\s*\)|Date\.now\(\s*\))/

/** Lines (1-based) in `source` that depend on an unpinned clock. Empty when the file pins it. */
export function unpinnedClockLines(source: string): number[] {
  if (PINNED.test(source)) return []
  const lines: number[] = []
  source.split('\n').forEach((line, i) => {
    const code = line.trim()
    if (code.startsWith('//') || code.startsWith('*')) return
    if (LITERAL_YEAR.test(line) || WALL_CLOCK_ASSERT.test(line)) lines.push(i + 1)
  })
  return lines
}

function scan(): Record<string, number> {
  const extra = process.env.TEST_CLOCK_EXTRA_DIR
  const files = [
    ...globSync(['tests/**/*.{test,spec}.{ts,tsx}', 'e2e/**/*.spec.ts', 'services/**/*.test.ts', 'packages/**/*.test.ts'], {
      nodir: true,
      ignore: '**/node_modules/**',
      // The baseline's keys are posix; Windows glob matches are not (ADEV-810).
    }).map(file => toPosixPath(file)),
    ...(extra ? globSync('*.{test,spec}.{ts,tsx}', { nodir: true, cwd: extra, absolute: true }) : []),
  ]
  const counts: Record<string, number> = {}
  for (const file of files.sort()) {
    const n = unpinnedClockLines(readFileSync(file, 'utf8')).length
    if (n > 0) counts[file] = n
  }
  return counts
}

function main() {
  const counts = scan()
  if (process.argv.includes('--update-baseline')) {
    writeFileSync(BASELINE_PATH, JSON.stringify(counts, null, 2) + '\n')
    console.log(`check:test-clock baseline written: ${Object.keys(counts).length} files`)
    return
  }
  const baseline: Record<string, number> = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))
  const problems: string[] = []
  for (const [file, n] of Object.entries(counts)) {
    const allowed = baseline[file] ?? 0
    if (n > allowed) {
      const lines = unpinnedClockLines(readFileSync(file, 'utf8')).join(', ')
      problems.push(`${file}:${lines} — ${n} unpinned clock use(s), baseline ${allowed}`)
    }
  }
  const fixed = Object.keys(baseline).filter(file => !(file in counts))
  if (problems.length > 0) {
    console.error('Tests that depend on the real clock without pinning it:\n  ' + problems.join('\n  '))
    console.error('\nPin it: vi.useFakeTimers(); vi.setSystemTime(new Date(...)) (Playwright: page.clock), or derive the date from "now".')
    process.exit(1)
  }
  if (fixed.length > 0) {
    console.error(`Fixed, so remove from scripts/test-clock-baseline.json (npm run check:test-clock -- --update-baseline):\n  ${fixed.join('\n  ')}`)
    process.exit(1)
  }
  console.log(`check:test-clock OK (${Object.keys(baseline).length} baselined files)`)
}

if (require.main === module) main()
