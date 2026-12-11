/**
 * RULE — ADEV-815 (task e4d3f698): no test spawns a bare `npx`.
 *
 * On Windows `npx` is a `.cmd` shim, and since the CVE-2024-27980 fix Node will not run one
 * without a shell, so `spawnSync('npx', …)` fails with ENOENT (or runs nothing and returns empty
 * stdout). Five script tests did exactly that. Spawn tsx through tests/helpers/tsx-spawn.ts
 * (`runTsxSync` / `execTsxSync`) instead.
 *
 * It lives in tests/rules/ because scanning the repo's source is the behaviour under test here,
 * which is the exemption the ADEV-296 source-pin ratchet makes for this directory.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const TESTS = join(ROOT, 'tests')
// The helper names the calls it replaces in its doc comments.
const HELPER = 'tests/helpers/tsx-spawn.ts'
const BARE_NPX_SPAWN = /\b(execFileSync|spawnSync|execFile|spawn|execSync|exec)\(\s*['"`]npx['"`]/

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules') continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(entry)) out.push(full)
  }
  return out
}

export function findBareNpxSpawns(): string[] {
  const hits: string[] = []
  for (const full of walk(TESTS)) {
    const file = relative(ROOT, full).split('\\').join('/')
    if (file === HELPER || file === 'tests/rules/no-bare-npx-spawn-adev-815.test.ts') continue
    readFileSync(full, 'utf8')
      .split(/\r?\n/)
      .forEach((line, i) => {
        if (BARE_NPX_SPAWN.test(line)) hits.push(`${file}:${i + 1}: ${line.trim()}`)
      })
  }
  return hits
}

describe('no test spawns a bare npx (ADEV-815)', () => {
  it('matches the shapes the five Windows reds used', () => {
    expect(BARE_NPX_SPAWN.test(`execFileSync('npx', ['tsx', script])`)).toBe(true)
    expect(BARE_NPX_SPAWN.test(`spawnSync("npx", args, { encoding: 'utf8' })`)).toBe(true)
    expect(BARE_NPX_SPAWN.test(`runTsxSync([script], { encoding: 'utf8' })`)).toBe(false)
  })

  it('finds none under tests/', () => {
    const hits = findBareNpxSpawns()
    expect(hits, `use tests/helpers/tsx-spawn.ts instead:\n${hits.join('\n')}`).toEqual([])
  })
})
