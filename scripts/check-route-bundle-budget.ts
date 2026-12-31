/**
 * Fail when any route's first-load JS (gzipped) grows past the ratchet ceiling (AWTD-1593).
 *
 *   npx next build && npm run check:bundle
 *
 * Over the ceiling, a change is compared with the `main` commit it sits on, which this builds in
 * a temporary worktree (a few minutes, and only then). `main` itself is held to the ceiling
 * (ADEV-1594).
 *
 * Reads `.next/diagnostics/route-bundle-stats.json`, which `next build` writes. Logic and
 * the budget numbers live in scripts/lib/route-bundle-budget.ts; the measurement history
 * is in docs/PERFORMANCE_BUDGETS.md ("Initial JavaScript").
 */

import { execFileSync } from 'child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { gzipSync } from 'zlib'
import {
  ALLOWANCE_KIB,
  CEILING_KIB,
  TARGET_KIB,
  baseCommitOf,
  grownPastBase,
  judge,
  kib,
  measureRoutes,
  type RouteBundleStat,
  type RouteSize,
} from './lib/route-bundle-budget'

const root = process.cwd()
const statsIn = (dir: string) => join(dir, '.next/diagnostics/route-bundle-stats.json')
const fmt = (bytes: number) => `${kib(bytes).toFixed(1)} KiB`
const git = (args: string[]) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

/** Route sizes of the build in `dir`, heaviest first. */
function measure(dir: string): RouteSize[] {
  const stats = JSON.parse(readFileSync(statsIn(dir), 'utf8')) as RouteBundleStat[]
  return measureRoutes(stats, (chunk) => gzipSync(readFileSync(join(dir, chunk))).length)
}

/** Build `sha` with its own dependencies: a dependency bump is a change like any other. */
function measureCommit(sha: string): RouteSize[] {
  try {
    git(['cat-file', '-e', `${sha}^{commit}`])
  } catch {
    // CI checks out one commit.
    git(['fetch', '--quiet', '--no-tags', '--depth=1', 'origin', sha])
  }
  const dir = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'bundle-base-'))
  try {
    git(['worktree', 'add', '--detach', '--force', dir, sha])
    // Both builds must inline the same public values.
    for (const file of ['.env', '.env.local']) {
      if (existsSync(join(root, file)) && !existsSync(join(dir, file))) {
        symlinkSync(join(root, file), join(dir, file))
      }
    }
    // `npm run` describes this checkout in npm_* variables, which must not reach the other one.
    const env = { ...process.env, HUSKY: '0' }
    for (const key of Object.keys(env)) if (/^npm_/i.test(key)) delete (env as NodeJS.ProcessEnv)[key]
    const npm = (args: string[]) =>
      execFileSync('npm', args, { cwd: dir, env, stdio: ['ignore', 'inherit', 'inherit'] })
    npm(['ci', '--no-audit', '--no-fund'])
    npm(['run', 'build:next'])
    return measure(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    git(['worktree', 'prune'])
  }
}

/** The over-ceiling routes this change answers for: all of them, unless `main` was already there. */
function blamedRoutes(overCeiling: RouteSize[]): RouteSize[] {
  const base = baseCommitOf(process.env, git)
  if (!base) return overCeiling
  const name = `main at ${base.slice(0, 8)}`
  console.log(`\nOver the ${CEILING_KIB} KiB ceiling. Building ${name} to see whether this change did it.`)
  try {
    const before = measureCommit(base)
    console.log(`\n${name}: heaviest route ${fmt(before[0].gzipBytes)}  ${before[0].route}`)
    return grownPastBase(overCeiling, before)
  } catch (error) {
    console.error(`\n${name} could not be measured, so the ceiling decides: ${(error as Error).message}`)
    return overCeiling
  }
}

if (!existsSync(statsIn(root))) {
  console.error(`❌ ${statsIn(root)} is missing. Run \`next build\` first.`)
  process.exit(1)
}

const sizes = measure(root)
const verdict = judge(sizes)

console.log(`Initial JS, gzipped first load, ${sizes.length} routes (ceiling ${CEILING_KIB} KiB, target ${TARGET_KIB} KiB)`)
for (const s of sizes.slice(0, 5)) console.log(`  ${fmt(s.gzipBytes).padStart(10)}  ${s.route}`)
console.log(`  ${verdict.overTarget.length} of ${sizes.length} routes are over the ${TARGET_KIB} KiB target.`)

if (!verdict.ok) {
  const blamed = blamedRoutes(verdict.overCeiling)
  if (blamed.length === 0) {
    console.log(
      `\n✅ Over the ${CEILING_KIB} KiB ceiling, but this change adds no more than ${ALLOWANCE_KIB} KiB ` +
        'to any route over it. main needs the room back; this change does not have to find it.',
    )
    process.exit(0)
  }
  console.error(`\n❌ ${blamed.length} route(s) grew past the ${CEILING_KIB} KiB ceiling:`)
  for (const s of blamed) console.error(`  ${fmt(s.gzipBytes).padStart(10)}  ${s.route}`)
  console.error(
    '\nThe ceiling is a ratchet: it only goes down. Find what the change added to the first load ' +
      '(a static import that could be next/dynamic, a library pulled into a client component) ' +
      'rather than raising CEILING_KIB in scripts/lib/route-bundle-budget.ts.',
  )
  process.exit(1)
}

if (verdict.lowerCeilingTo !== undefined) {
  console.log(
    `\n⬇️  The heaviest route is now ${fmt(verdict.heaviest!.gzipBytes)}: lower CEILING_KIB to ` +
      `${verdict.lowerCeilingTo} in scripts/lib/route-bundle-budget.ts and record it in docs/PERFORMANCE_BUDGETS.md.`,
  )
}
console.log(`\n✅ Every route is within the ${CEILING_KIB} KiB ceiling.`)
