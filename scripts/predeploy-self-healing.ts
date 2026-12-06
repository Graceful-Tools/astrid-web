#!/usr/bin/env tsx

/**
 * Self-Healing Pre-Deploy Script
 *
 * This script implements an agentic self-healing workflow that:
 * 1. Runs all quality checks
 * 2. Analyzes failures and determines fixes
 * 3. Applies auto-fixes where possible
 * 4. Re-runs failed checks (up to maxRetries)
 * 5. Creates Astrid tasks for issues that can't be auto-fixed
 * 6. Provides detailed reports on what was fixed/escalated
 *
 * Usage:
 *   npm run predeploy:self-healing        # Run with auto-fix
 *   npm run predeploy:self-healing --dry  # Analyze only, no fixes
 *   npm run predeploy:self-healing --ci   # CI mode (create tasks, exit 1 on failure)
 */

import { execSync, spawnSync, SpawnSyncReturns } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { hostname } from 'os'
import path from 'path'
import { loadScriptEnv } from './lib/load-env'
// Who files, comments on and resolves these tasks (AWTD-1311). Run from the
// runner, so unsigned they all arrive under the OAuth client owner's name.
import { agentSignature } from './lib/agent-author'
import { classifyVitestFailure, isVitestCheck } from './lib/vitest-starvation'
import {
  PREDEPLOY_REPORT_TAG,
  predeployReportScope,
  findAllReportTasks,
  findReportTask,
  ciRunUrl,
  type PredeployTaskLike,
  type TaskPage,
} from './lib/predeploy-report-tasks'

// Save original environment BEFORE dotenv loads, to use for build commands
// This prevents dotenv-loaded variables from affecting the Next.js build
const originalEnv = { ...process.env }

loadScriptEnv()

// Configuration - customize for your project
const CONFIG = {
  maxRetries: 3,
  astridListId: process.env.ASTRID_OAUTH_LIST_ID || process.env.ASTRID_BUGS_LIST_ID || 'a623f322-4c3c-49b5-8a94-d2d9f00c82ba',
  createTasks: true,
  verboseOutput: true,
}

interface TestStats {
  passed: number
  failed: number
  skipped: number
  total: number
}

/**
 * Trim a tool's combined stdout+stderr down to the parts useful for diagnosis.
 *
 * The previous behavior — slice(0, 1500) — captured only the noisy *start* of
 * test runs (warm-up logs, [Auth] env checks, broadcast tracing) and cut off
 * before vitest's failure summary, which is always at the end. Result: every
 * auto-filed failure task said "Vitest failed" with no test names attached.
 *
 * This helper:
 *   - Strips ANSI escape codes (CI=true / NO_COLOR usually handles this, but
 *     belt-and-braces in case a tool ignores both).
 *   - For tsc-style output (lines like `path.ts(L,C): error TSxxxx:`) it
 *     extracts only the error lines.
 *   - For everything else it keeps the head (200 chars, for command context)
 *     plus the tail (3000 chars, where vitest/jest/playwright land their
 *     `Tests N failed` summary and the per-test ❯ + AssertionError blocks).
 */
export function formatFailureOutput(raw: string): string {
  const stripped = raw.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '')

  const tscErrorLine = /^.+\.tsx?\(\d+,\d+\): error TS\d+:/m
  if (tscErrorLine.test(stripped)) {
    const errors = stripped
      .split('\n')
      .filter((line) => /^.+\.tsx?\(\d+,\d+\): error TS\d+:/.test(line) || /^\s+/.test(line))
    const joined = errors.join('\n').slice(0, 3500)
    return joined + (errors.join('\n').length > 3500 ? '\n... (truncated)' : '')
  }

  const HEAD = 200
  const TAIL = 3000
  if (stripped.length <= HEAD + TAIL) return stripped
  return `${stripped.slice(0, HEAD)}\n... (middle truncated) ...\n${stripped.slice(-TAIL)}`
}

/**
 * What to report for a check that failed without printing anything (AWTD-1404).
 *
 * execSync's own message is then just `Command failed: <cmd>`, which says
 * nothing about why. How the process ended is the one fact left: an exit
 * status means the command gave up on its own, a signal means something
 * killed it.
 */
export function describeSilentFailure(
  command: string,
  error: { status?: number | null; signal?: string | null },
): string {
  const ending = error.signal
    ? `was killed by ${error.signal}`
    : typeof error.status === 'number'
      ? `exited with status ${error.status}${describeWindowsStatus(error.status)}`
      : 'ended without an exit status or a signal'
  return `\`${command}\` printed nothing and ${ending}.`
}

/**
 * Windows reports a process that could not start as an NTSTATUS exit code, a
 * ten-digit decimal nobody recognises (AWTD-1655). The two launch failures
 * mean the command never ran at all, which is the fact the reader needs.
 */
const WINDOWS_LAUNCH_STATUSES: Record<number, string> = {
  0xc0000142: 'STATUS_DLL_INIT_FAILED: Windows could not start the process',
  0xc0000135: 'STATUS_DLL_NOT_FOUND: Windows could not start the process',
}

function describeWindowsStatus(status: number): string {
  const meaning = WINDOWS_LAUNCH_STATUSES[status]
  if (!meaning) return ''
  return ` (0x${status.toString(16).toUpperCase()}, ${meaning})`
}

/** Below this, a silent failure cannot have done any work. */
const LAUNCH_FAILURE_MAX_MS = 1_000

/**
 * Did the machine fail to start processes, rather than the code fail checks?
 * (AWTD-1655)
 *
 * True when at least three checks failed and every one of them died within a
 * second without printing a byte. One or two silent failures can be a real
 * check giving up early; a whole run of them is the environment.
 */
export function isEnvironmentLaunchFailure(
  failed: ReadonlyArray<{ output: string; duration: number }>,
): boolean {
  return (
    failed.length >= 3 &&
    failed.every((c) => c.duration < LAUNCH_FAILURE_MAX_MS && /^`[^`]+` printed nothing and /.test(c.output))
  )
}

/**
 * Where a report was produced (AWTD-1404). Without it, a report nobody expected
 * cannot be traced back to the machine, checkout or commit that filed it.
 */
export function reportProvenance(where: {
  host: string
  cwd: string
  commit: string | null
}): string {
  return `**Ran on**: ${where.host} in \`${where.cwd}\` at ${where.commit ? `\`${where.commit}\`` : 'an unknown commit'}`
}

function currentProvenance(): string {
  let commit: string | null = null
  try {
    commit = execSync('git rev-parse --short HEAD', { encoding: 'utf-8', stdio: 'pipe' }).trim() || null
  } catch {
    // Not a git checkout, or git is missing; the line says so.
  }
  return reportProvenance({ host: hostname(), cwd: process.cwd(), commit })
}

interface CheckResult {
  name: string
  command: string
  passed: boolean
  output: string
  duration: number
  autoFixable: boolean
  fixCommand?: string
  fixDescription?: string
  testStats?: TestStats
  /** Per-check budget. One global value made the slowest check unpassable. */
  timeoutMs: number
  /** True when the check was killed at its budget rather than failing. */
  timedOut?: boolean
  /**
   * True when the check went red only because vitest could not START workers,
   * and re-running just those files passed (task d036295d). The stage is
   * green; the note exists so a reader can see contention happened.
   */
  recoveredFromStarvation?: string
}

interface FixAttempt {
  check: string
  fixCommand: string
  success: boolean
  output: string
}

/**
 * Budget for a check that should be quick. Also the ceiling for "quick" — a
 * wedged lint must not hold the gate for half an hour.
 */
export const DEFAULT_CHECK_TIMEOUT_MS = 300_000

/** Budget for the compile-and-bundle checks. The build has hit 267s. */
export const BUILD_CHECK_TIMEOUT_MS = 900_000

/**
 * Budget for the full unit suite.
 *
 * It runs ~870s (594 files, 5,600 tests) on a developer machine. The old
 * hardcoded 300s meant this check could NEVER pass — and a timeout kill was
 * caught by the same `catch` as a real failure, so the gate reported
 * "Unit Tests (Vitest) failed" while the suite was green. Set with real
 * headroom: a budget equal to the runtime just fails on a slower day.
 */
export const TEST_CHECK_TIMEOUT_MS = 1_800_000

/**
 * Did the command die because WE killed it, rather than exiting on its own?
 *
 * `execSync` surfaces its `timeout` as a SIGTERM kill with a null status, and
 * some Node versions use an ETIMEDOUT code instead. A process that exited with
 * a status — however unhappily — decided its own fate and is a real failure.
 * SIGINT is excluded on purpose: that is a person pressing Ctrl-C.
 */
export function isTimeoutKill(error: {
  killed?: boolean
  signal?: string | null
  code?: string
}): boolean {
  if (error?.code === 'ETIMEDOUT') return true
  return error?.killed === true && error?.signal === 'SIGTERM'
}

export interface CheckOutcome {
  timedOut: boolean
  /** One-line console form. */
  label: string
  /** Sentence for the auto-filed task, where the distinction actually matters. */
  summary: string
}

/**
 * Describe how a check ended, distinguishing "it failed" from "we killed it".
 *
 * Collapsing the two cost a full investigation every time it happened: a killed
 * vitest never prints its summary, so the report named no failing test and the
 * only way to learn the suite was fine was to run it by hand.
 */
export function describeCheckOutcome(
  name: string,
  error: { killed?: boolean; signal?: string | null; code?: string },
  timeoutMs: number,
): CheckOutcome {
  if (isTimeoutKill(error)) {
    const seconds = Math.round(timeoutMs / 1000)
    return {
      timedOut: true,
      label: `${name} TIMED OUT after ${seconds}s`,
      summary:
        `\`${name}\` did not finish within its ${seconds}s budget and was killed. ` +
        `This is NOT a test failure — the command never reported a result, so no ` +
        `test failure should be inferred from it. Either the check needs a larger ` +
        `timeout, or it is genuinely hanging. Run it directly to find out which.`,
    }
  }

  return {
    timedOut: false,
    label: `${name} failed`,
    summary: `\`${name}\` exited non-zero.`,
  }
}

/**
 * Define all checks with their auto-fix commands
 */
export function getChecks(): Omit<CheckResult, 'passed' | 'output' | 'duration'>[] {
  return [
    // Quick checks first
    {
      // FIRST, and deliberately so. Every other check reads the generated
      // client, and a stale one fails them as if the source were broken: a
      // schema change once filed a "Predeploy Failed: TypeScript" task full of
      // `Property 'agentMailbox' does not exist on type` errors against code
      // that was correct (task ea700455). This check used to sit ten places
      // further down AND only prove the package was requirable — true of a
      // stale client too — so it could neither catch the drift nor auto-fix it
      // in time.
      name: 'Prisma Client',
      command: 'npm run check:prisma-client',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: true,
      fixCommand: 'npx prisma generate',
      fixDescription: 'Regenerate Prisma client (schema drifted from generated client)',
    },
    {
      // `npm run typecheck` is `next typegen && tsc --noEmit`, and the typegen
      // half is load-bearing here (AWTD-1245). tsconfig.json includes
      // `.next/types/**` and next-env.d.ts imports `.next/types/routes.d.ts`,
      // so tsc type-checks GENERATED route types — which used to be whatever
      // the `Build` gate left behind on its previous run, fifteen places
      // further down this list. Deleting a route therefore failed this gate
      // with `TS2307 … route.js` on a tree where tsc was clean, twice filing a
      // "Predeploy Failed: TypeScript" task; the second held up a deploy.
      //
      // Generating costs ~0.4s. Note that CLEANING does the opposite: with no
      // `.next/types/routes.d.ts` at all, next-env.d.ts's import fails and
      // this gate goes red for a third reason.
      name: 'TypeScript',
      command: 'npm run typecheck',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false, // Type errors need manual fix
    },
    {
      // The check above uses the root tsconfig.json, which EXCLUDES
      // `tests/**/*` — so type errors in the test tree were reported by no
      // gate at all (AWTD-908). Harmless for a test that asserts at runtime;
      // not harmless for tests/api/v1-contract.test.ts, whose whole mechanism
      // is `as const satisfies ReadonlyArray<keyof T>` — a compile-time
      // assertion nothing was compiling. It sat green while four keys left
      // V1List and seven more were added to it.
      //
      // KEPT DELIBERATELY alongside 'Test Tree Types' below, which now also
      // covers this file (AWTD-916). It is a second lock on the one test whose
      // mechanism IS the compiler: the broader gate works from a list of
      // excluded files, and this one cannot be switched off by adding a line
      // to that list. See tsconfig.contract-tests.json.
      name: 'Contract Test Types',
      command: 'npm run typecheck:contract-tests',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false, // A drifted contract pin is a decision, not a fix
    },
    {
      // The rest of the test tree (AWTD-916). tsconfig.test-tree.json now
      // covers `tests/**` with NO exclusions — this began as a ratchet around
      // 1318 errors in 193 files, and that list is empty.
      //
      // A failure here is a test whose fixtures are not the shapes it claims.
      // Fix the test; do not add an exclusion.
      name: 'Test Tree Types',
      command: 'npm run typecheck:tests',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false,
    },
    {
      name: 'ESLint',
      command: 'npm run lint',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: true,
      fixCommand: 'npm run lint -- --fix',
      fixDescription: 'Auto-fix lint errors',
    },
    {
      // The reuse-first rollup (CLAUDE.md rule 6, docs/CODE_REUSE_AND_CONSISTENCY.md):
      // inline owner/admin checks, brand literals, personal addresses. `check:reuse` is
      // --strict, but nothing that could fail ran it, so it sat red on main (AWTD-1458).
      // After ESLint, which enforces the per-file subset; a second or so, so it costs
      // nothing ahead of Vitest. Not auto-fixed: each hit wants the right helper.
      name: 'Reuse First',
      command: 'npm run check:reuse',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false,
    },
    {
      // The design ratchet (docs/specs/DESIGN_SYSTEM.md → The ratchet, AWTD-1575):
      // palette classes, hex/rgb colours, inline styles, arbitrary sizes, durations and
      // JSX copy may not rise above tests/rules/design-metrics.budget.json. Vitest runs
      // the same check, but there a regression is one failure among 3000 and a red Vitest
      // gate is routinely read as a load flake; as its own step it is named in a second.
      // Not auto-fixed: each hit wants a token, theme class or i18n key.
      name: 'Design Consistency',
      command: 'npm run check:design',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false,
    },
    {
      name: 'Model Sync',
      command: 'npm run check:model-sync',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false,
    },
    {
      // astrid-core's Rust tests compile in contracts/fixtures/, generated from this repo's
      // shared rules. A change to one of those rules has to regenerate its fixture in the same
      // PR, so the drift is caught where it is made (AWTD-1031). Not auto-fixed: regenerating
      // is a contract change for every client, which is a decision, not a repair.
      name: 'Contract Fixtures',
      command: 'npm run check:contract-fixtures',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false,
    },
    {
      name: 'Documentation Links',
      command: 'npm run check:docs',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false,
    },
    {
      // The STATIC half of the risk gate: every top-level v1 route family has a
      // coverage decision, the manifests point at files that exist, and no test
      // is skipped indefinitely. Seconds, because it globs and parses rather
      // than running anything.
      //
      // It lives here because it used to run ONLY in CI, inside
      // `test:risk-coverage` alongside a full coverage run. So adding a v1
      // route family without triaging it left predeploy green and turned the
      // E2E workflow red afterwards — which is how `app-version` shipped
      // untriaged. The expensive coverage half stays in CI.
      name: 'Risk Controls',
      command: 'npm run check:risk-controls',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false, // Triaging a new route family is a decision, not a fix
    },
    {
      // ADEV-544: a test with a fixed date and no pinned clock goes red later (ADEV-485, ADEV-519).
      name: 'Test Clock',
      command: 'npm run check:test-clock',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false, // Pinning the clock is a test decision, not a fix
    },
    {
      name: 'API Breaking Changes',
      command: 'npm run check:api-breaking',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false,
    },
    {
      // A whole feature shipped untranslated once, in all eleven locales at
      // the same time, because nothing was checking (task d818849d).
      name: 'Locale Key Parity',
      command: 'npm run check:i18n',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false,
    },
    {
      // CRON_SECRET was absent from the env validator for months while every
      // cron route failed closed on it. lib/env.ts is the registry now, and
      // this fails if it, .env.example and the source ever disagree again
      // (task 0c387855).
      name: 'Environment Registry',
      command: 'npm run check:env',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false,
    },
    {
      // The same question as CI's `dependency-audit` job — critical/high in the
      // shipping tree — asked where agents and the deploy runner actually look.
      // That job went red on a vite advisory and PR #461 merged past it, because
      // predeploy ran no audit at all (AWTD-1301). Exit 3 is UNKNOWN (the tool
      // could not prove advisories are visible), and a gate reads that as red.
      // Not auto-fixed: which version to move to is a decision, not a repair.
      name: 'Production Advisories',
      command: 'npm run audit:prod',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false,
    },
    {
      // ~2,900 lines of lib/ had no import sites, one of which shadowed the
      // enforcing withAuth without its capability option — a route importing
      // the wrong one silently lost its gate (task 1b381810).
      name: 'Unimported Modules',
      command: 'npm run check:unimported',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false,
    },
    {
      name: 'Unit Tests (Vitest)',
      command: 'npm run test:run',
      timeoutMs: TEST_CHECK_TIMEOUT_MS,
      autoFixable: false, // Test failures need investigation
    },
    {
      // services/copilot-gateway is its own package, excluded from the main
      // suite; its tests fake the SDK, so they run here without its deps
      // (ADEV-244). Agents can't merge .github changes, so this is where it gates.
      name: 'Copilot Gateway',
      command: 'npm run test:copilot-gateway',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false,
    },
    {
      // Runs every brands/*.brand.json through the real route handlers. Separate from
      // the Vitest gate so a whitelabel regression is reported as itself rather than
      // as one failure among 3000. Task 97208a72.
      name: 'Brand Profiles',
      command: 'npm run check:brands',
      timeoutMs: BUILD_CHECK_TIMEOUT_MS,
      autoFixable: false,
    },
    {
      name: 'Build',
      command: 'npm run build:next',
      timeoutMs: BUILD_CHECK_TIMEOUT_MS,
      autoFixable: true,
      fixCommand: 'rm -rf .next && npm run build:next',
      fixDescription: 'Clean build cache and rebuild',
    },
    {
      // Reads the route-bundle-stats.json the Build check just wrote, so it must stay
      // after it. Ratchet on gzipped first-load JS per route (AWTD-1593).
      name: 'Initial JS Budget',
      command: 'npm run check:bundle',
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      autoFixable: false,
    },
  ]
}

class SelfHealingPredeploy {
  private results: CheckResult[] = []
  private fixAttempts: FixAttempt[] = []
  private startTime = Date.now()

  /**
   * Parse Vitest output to extract test statistics
   */
  private parseVitestOutput(output: string): TestStats | undefined {
    // Match patterns like:
    // "Tests  1735 passed | 1 skipped (1736)"
    // "Tests  5 failed | 1730 passed (1735)"
    // "Tests  5 failed | 1730 passed | 2 skipped (1737)"
    let passed = 0
    let failed = 0
    let skipped = 0
    let total = 0

    // Look for the Tests summary line - be flexible with whitespace
    const testsLine = output.match(/Tests\s+.*\((\d+)\)/m)
    if (testsLine) {
      total = parseInt(testsLine[1], 10)

      // Parse individual counts from the line
      const passedMatch = testsLine[0].match(/(\d+)\s+passed/)
      const failedMatch = testsLine[0].match(/(\d+)\s+failed/)
      const skippedMatch = testsLine[0].match(/(\d+)\s+skipped/)

      if (passedMatch) passed = parseInt(passedMatch[1], 10)
      if (failedMatch) failed = parseInt(failedMatch[1], 10)
      if (skippedMatch) skipped = parseInt(skippedMatch[1], 10)

      return { passed, failed, skipped, total }
    }

    return undefined
  }

  /**
   * Parse Playwright E2E output to extract test statistics
   */
  private parsePlaywrightOutput(output: string): TestStats | undefined {
    // Match patterns like:
    // "15 passed (30s)"
    // "3 failed, 12 passed (25s)"
    // "2 skipped, 13 passed (28s)"
    const passedMatch = output.match(/(\d+)\s+passed/)
    const failedMatch = output.match(/(\d+)\s+failed/)
    const skippedMatch = output.match(/(\d+)\s+skipped/)

    if (passedMatch || failedMatch) {
      const passed = parseInt(passedMatch?.[1] || '0', 10)
      const failed = parseInt(failedMatch?.[1] || '0', 10)
      const skipped = parseInt(skippedMatch?.[1] || '0', 10)
      const total = passed + failed + skipped

      return { passed, failed, skipped, total }
    }

    return undefined
  }

  /**
   * Parse iOS test output to extract test statistics
   */
  private parseIOSTestOutput(output: string): TestStats | undefined {
    // Match patterns like:
    // "Test case 'TaskModelTests.testCreateMinimalTask()' passed"
    // "** TEST SUCCEEDED **" or "** TEST FAILED **"
    const passedTests = (output.match(/Test case .* passed/g) || []).length
    const failedTests = (output.match(/Test case .* failed/g) || []).length

    if (passedTests > 0 || failedTests > 0) {
      return {
        passed: passedTests,
        failed: failedTests,
        skipped: 0,
        total: passedTests + failedTests,
      }
    }

    return undefined
  }


  /**
   * Parse test stats from output based on check type
   */
  private parseTestStats(checkName: string, output: string): TestStats | undefined {
    if (isVitestCheck(checkName)) {
      return this.parseVitestOutput(output)
    }
    if (checkName.includes('E2E') || checkName.includes('Playwright')) {
      return this.parsePlaywrightOutput(output)
    }
    if (checkName.includes('iOS')) {
      return this.parseIOSTestOutput(output)
    }
    return undefined
  }

  /**
   * Format test stats for display
   */
  private formatTestStats(stats: TestStats): string {
    const parts: string[] = []
    if (stats.failed > 0) parts.push(`${stats.failed} failed`)
    if (stats.passed > 0) parts.push(`${stats.passed} passed`)
    if (stats.skipped > 0) parts.push(`${stats.skipped} skipped`)
    return `${parts.join(', ')} (${stats.total} total)`
  }

  /**
   * Re-run only the files vitest never started.
   *
   * Safe precisely because a file that did not start has no result to
   * preserve, and cheap — seconds against a ~130s suite. Nothing is retried
   * when the pool named no file: there is no such thing as re-running an
   * unnamed file, and re-running the WHOLE suite on a machine already too
   * loaded to boot a worker is how a 10-minute gate became a 34-minute one.
   */
  private recoverStarvedFiles(
    check: Omit<CheckResult, 'passed' | 'output' | 'duration'>,
    files: string[],
  ): { passed: boolean; note: string } {
    if (files.length === 0) {
      return {
        passed: false,
        note: 'No unstarted file was named, so there is nothing to re-run. Re-run the gate when the machine is quieter.',
      }
    }

    const list = files.map((file) => JSON.stringify(file)).join(' ')
    console.log(`\n🔁 Re-running ${files.length} file(s) vitest could not start...`)

    try {
      const output = execSync(`${check.command} -- ${list}`, {
        encoding: 'utf-8',
        stdio: 'pipe',
        timeout: check.timeoutMs,
        maxBuffer: 50 * 1024 * 1024,
        env: { ...originalEnv, FORCE_COLOR: '0', CI: 'true', NO_COLOR: '1' },
      })
      const stats = this.parseVitestOutput(output)
      // Belt and braces: a retry that itself reports failures is a failure,
      // even though execSync exiting zero should already rule that out.
      if (stats && stats.failed > 0) {
        return { passed: false, note: `Re-run of the unstarted files reported ${stats.failed} failure(s) — a real one.` }
      }
      return {
        passed: true,
        note:
          `Re-ran ${files.length} file(s) vitest could not start; all passed. ` +
          `The stage is green. Files: ${files.join(', ')}`,
      }
    } catch {
      return {
        passed: false,
        note: `Re-run of the unstarted files did not pass, so this is not contention alone. Files: ${files.join(', ')}`,
      }
    }
  }

  /**
   * Run a single check and capture results
   */
  private runCheck(check: Omit<CheckResult, 'passed' | 'output' | 'duration'>): CheckResult {
    const start = Date.now()

    if (CONFIG.verboseOutput) {
      console.log(`\n🔍 Running: ${check.name}...`)
    }

    try {
      // Use originalEnv (before dotenv loaded) to avoid polluting build with .env.local variables
      // This fixes the "Cannot read properties of null (reading 'useContext')" error
      const output = execSync(check.command, {
        encoding: 'utf-8',
        stdio: 'pipe',
        // Per-check, not one global value. A single 300s ceiling made the unit
        // suite (~870s) permanently unpassable while reporting itself as a
        // test failure.
        timeout: check.timeoutMs,
        maxBuffer: 50 * 1024 * 1024, // 50MB buffer for large outputs
        env: { ...originalEnv, FORCE_COLOR: '0', CI: 'true', NO_COLOR: '1' },
      })

      const duration = Date.now() - start
      const testStats = this.parseTestStats(check.name, output)

      if (CONFIG.verboseOutput) {
        let message = `   ✅ ${check.name} passed (${(duration / 1000).toFixed(1)}s)`
        if (testStats) {
          message += ` - ${this.formatTestStats(testStats)}`
        }
        console.log(message)
      }

      return {
        ...check,
        passed: true,
        output: output || '',
        duration,
        testStats,
      }
    } catch (error: any) {
      const duration = Date.now() - start
      // Concatenate stdout + stderr so vitest's failure summary (which can land
      // in either stream depending on reporter) and tsc's stderr-mixed errors
      // are both captured in the report.
      const stdout = error.stdout || ''
      const stderr = error.stderr || ''
      // A spawn error (ENOENT, EAGAIN) names its cause in the message; a plain
      // non-zero exit only repeats the command, so describe how it ended instead.
      const message: string = error.message || ''
      const output =
        [stdout, stderr].filter(Boolean).join('\n').trim() ||
        (message && !message.startsWith('Command failed')
          ? message
          : describeSilentFailure(check.command, error))
      const outcome = describeCheckOutcome(check.name, error, check.timeoutMs)

      // A killed command prints no summary, so any stats parsed out of its
      // partial output describe a run that never finished. Reporting them
      // would be inventing a result.
      const testStats = outcome.timedOut ? undefined : this.parseTestStats(check.name, output)

      // Vitest counts a file it could not START as a failing file, so a
      // machine saturated by the other repo's build turns the gate red naming
      // files that are fine (task d036295d). Only ever reached when NOTHING
      // failed — classifyVitestFailure stands aside for a real regression.
      if (!outcome.timedOut && isVitestCheck(check.name)) {
        const verdict = classifyVitestFailure(output, testStats)
        if (verdict.kind === 'starved') {
          const recovery = this.recoverStarvedFiles(check, verdict.unstartedFiles)
          if (recovery.passed) {
            if (CONFIG.verboseOutput) {
              console.log(
                `   ✅ ${check.name} passed (${(duration / 1000).toFixed(1)}s) - ` +
                  `${testStats ? this.formatTestStats(testStats) : 'no summary'}`,
              )
              console.log(`      ${recovery.note}`)
            }
            return {
              ...check,
              passed: true,
              output: `${verdict.summary}\n\n${recovery.note}\n\n${output}`,
              duration: Date.now() - start,
              testStats,
              recoveredFromStarvation: recovery.note,
            }
          }

          // Not recovered: still red, but described for what it is rather than
          // as a test failure, so nobody re-reads a suite that never ran.
          if (CONFIG.verboseOutput) {
            console.log(`   ⚠️  ${check.name} could not run (${(duration / 1000).toFixed(1)}s)`)
            console.log(`      ${verdict.summary}`)
            if (recovery.note) console.log(`      ${recovery.note}`)
          }
          return {
            ...check,
            passed: false,
            output: [verdict.summary, recovery.note, output].filter(Boolean).join('\n\n'),
            duration: Date.now() - start,
            testStats,
          }
        }
      }

      if (CONFIG.verboseOutput) {
        let message = `   ${outcome.timedOut ? '⏱️' : '❌'}  ${outcome.label} (${(duration / 1000).toFixed(1)}s)`
        if (testStats) {
          message += ` - ${this.formatTestStats(testStats)}`
        }
        console.log(message)
        if (outcome.timedOut) {
          console.log(`      ${outcome.summary}`)
        }
      }

      return {
        ...check,
        passed: false,
        timedOut: outcome.timedOut,
        output: outcome.timedOut ? `${outcome.summary}\n\n${output}` : output,
        duration,
        testStats,
      }
    }
  }

  /**
   * Attempt to auto-fix a failed check
   */
  private attemptFix(result: CheckResult): FixAttempt {
    console.log(`\n🔧 Attempting auto-fix: ${result.fixDescription}`)
    console.log(`   Command: ${result.fixCommand}`)

    try {
      // Use originalEnv to avoid polluting fix commands with .env.local variables
      const output = execSync(result.fixCommand!, {
        encoding: 'utf-8',
        stdio: 'pipe',
        // A fix reruns the same work as its check (a clean rebuild, say), so it
        // needs the same budget.
        timeout: result.timeoutMs,
        env: { ...originalEnv, FORCE_COLOR: '0' },
      })

      console.log(`   ✅ Fix applied successfully`)

      return {
        check: result.name,
        fixCommand: result.fixCommand!,
        success: true,
        output: output || '',
      }
    } catch (error: any) {
      const output = error.stdout || error.stderr || error.message || ''
      console.log(`   ❌ Fix failed`)

      return {
        check: result.name,
        fixCommand: result.fixCommand!,
        success: false,
        output,
      }
    }
  }

  /**
   * Get OAuth token for Astrid API
   */
  private async getAstridToken(): Promise<string | null> {
    const clientId = process.env.ASTRID_OAUTH_CLIENT_ID
    const clientSecret = process.env.ASTRID_OAUTH_CLIENT_SECRET

    if (!clientId || !clientSecret) {
      return null
    }

    try {
      const response = await fetch('https://astrid.cc/api/v1/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'client_credentials',
          client_id: clientId,
          client_secret: clientSecret,
        }),
      })

      if (!response.ok) return null

      const { access_token } = await response.json()
      return access_token
    } catch {
      return null
    }
  }

  /**
   * Check if a similar task already exists
   */
  private async findExistingTask(errorSummary: string): Promise<string | null> {
    const token = await this.getAstridToken()
    if (!token) return null

    // Match the marker this script WRITES, never the words a human might
    // type. This used to be a substring match over every open task on the
    // board — `title.includes('Predeploy')` AND a 30-character slice of a
    // check name like "Build" — so any task a person wrote ABOUT the
    // predeploy gate was a candidate to be commented on. Same mistake, and
    // same fix, as scripts/lib/deployment-monitor-tasks.ts (task 8ef93fb9).
    // Paged (ADEV-299): the board holds more open tasks than one page.
    return (await findReportTask(this.openTaskPager(token), errorSummary))?.id ?? null
  }

  /** One page of the board's open tasks, for the report finders. */
  private openTaskPager(token: string) {
    return async (offset: number): Promise<TaskPage<PredeployTaskLike> | null> => {
      try {
        const response = await fetch(
          `https://astrid.cc/api/v1/tasks?listId=${CONFIG.astridListId}&completed=false&limit=100&offset=${offset}`,
          { headers: { 'X-OAuth-Token': token, 'Content-Type': 'application/json' } }
        )
        if (!response.ok) return null
        const data = await response.json()
        const tasks: PredeployTaskLike[] = data.tasks || []
        const total = Number(data.meta?.total ?? 0)
        return { tasks, hasMore: offset + tasks.length < total }
      } catch {
        return null
      }
    }
  }

  /**
   * Green again: close every open report with a "green again at <sha>" comment
   * (ADEV-299). Only a run that may file (main) may close, for the same reason.
   */
  private async closeReportTasks(): Promise<void> {
    if (!CONFIG.createTasks) return
    const scope = predeployReportScope({ cwd: process.cwd(), env: process.env })
    if (!scope.file) return
    const token = await this.getAstridToken()
    if (!token) return
    const sha = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
    for (const task of await findAllReportTasks(this.openTaskPager(token))) {
      if (task.id) await this.resolveTask(task.id, `Green again at ${sha || 'HEAD'}.`)
    }
  }

  /**
   * Create an Astrid task for unfixable issues
   */
  private async createAstridTask(
    failedChecks: CheckResult[],
    fixAttempts: FixAttempt[]
  ): Promise<string | null> {
    if (!CONFIG.createTasks) {
      console.log('\n📝 Task creation disabled, skipping...')
      return null
    }

    // ADEV-31: the board hears about main, not about a branch's red gate.
    const scope = predeployReportScope({ cwd: process.cwd(), env: process.env })
    if (!scope.file) {
      console.log(`\n📝 No board task: ${scope.reason}. Set ASTRID_PREDEPLOY_FILE_TASKS=1 to file anyway.`)
      return null
    }

    const token = await this.getAstridToken()
    if (!token) {
      console.log('\n⚠️  Astrid OAuth not configured - cannot create task')
      console.log('   Set ASTRID_OAUTH_CLIENT_ID and ASTRID_OAUTH_CLIENT_SECRET')
      return null
    }

    const failedNames = failedChecks.map((c) => c.name).join(', ')
    // Eighteen checks listed as failed sends the reader into the code when the
    // machine simply could not start a process (AWTD-1655). Such a run matches
    // only an earlier report of the same kind from the same machine, never a
    // real failure of its first check.
    const launchFailure = isEnvironmentLaunchFailure(failedChecks)
    const launchFailureTitle = `could not start any check on ${hostname()}`
    const errorSummary = launchFailure ? launchFailureTitle : failedChecks[0]?.name || 'Unknown'

    // A task titled "Predeploy Failed" for a check that was merely killed sends
    // the reader hunting a broken test that does not exist.
    const allTimedOut = failedChecks.length > 0 && failedChecks.every((c) => c.timedOut)
    const title = launchFailure
      ? `⚙️ Predeploy ${launchFailureTitle}`
      : allTimedOut
        ? `⏱️ Predeploy Timed Out: ${failedNames}`
        : `🔴 Predeploy Failed: ${failedNames}`
    const runUrl = ciRunUrl(process.env)
    const launchFailureNote = launchFailure
      ? `\n> **Not a code failure.** Every check below died within a second without printing anything, so ` +
        `this machine could not start processes when it ran. Fix the machine (on Windows, a reboot or an ` +
        `interactive sign-in usually clears it), then re-run \`npm run predeploy\`. No auto-fix was attempted.\n`
      : ''

    // The tag is what findExistingTask matches on. It is written here, next to
    // the heading, so the writer and the reader cannot drift apart.
    const description = `${PREDEPLOY_REPORT_TAG}

## Automated Predeploy Failure Report

**Generated**: ${new Date().toISOString()}
**Duration**: ${((Date.now() - this.startTime) / 1000).toFixed(1)}s
${currentProvenance()}${runUrl ? `\n**Run**: ${runUrl}` : ''}
${launchFailureNote}
### Failed Checks

${failedChecks
  .map(
    (c) => `#### ${c.timedOut ? '⏱️' : '❌'} ${c.name}${c.timedOut ? ' — TIMED OUT, not failed' : ''}
- **Command**: \`${c.command}\`
- **Auto-fixable**: ${c.autoFixable ? 'Yes' : 'No'}
- **Duration**: ${(c.duration / 1000).toFixed(1)}s (budget ${(c.timeoutMs / 1000).toFixed(0)}s)

**Output**:
\`\`\`
${formatFailureOutput(c.output)}
\`\`\`
`
  )
  .join('\n')}

### Auto-Fix Attempts

${
  fixAttempts.length > 0
    ? fixAttempts
        .map(
          (f) =>
            `- **${f.check}**: ${f.success ? '✅ Fixed' : '❌ Failed'}\n  - Command: \`${f.fixCommand}\``
        )
        .join('\n')
    : '_No auto-fixes were attempted_'
}

### Action Items

- [ ] Investigate the failing check(s)
- [ ] Fix the root cause
- [ ] Run \`npm run predeploy:full\` to verify
- [ ] Commit and push fixes

---
*Created by Self-Healing Predeploy Script*`

    // One open report (ADEV-571): a repeat red run refreshes it with the newest
    // failing checks in its title, and the occurrence (checks and run link) is a
    // comment. The description is never replaced (task 8ef93fb9).
    const existingTaskId = await this.findExistingTask(errorSummary)
    if (existingTaskId) {
      console.log(`\n📝 Found existing task for this issue: ${existingTaskId}`)
      await this.addTaskComment(existingTaskId, failedChecks, fixAttempts)
      try {
        await fetch(`https://astrid.cc/api/v1/tasks/${existingTaskId}`, {
          method: 'PATCH',
          headers: { 'X-OAuth-Token': token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ title, ...(await agentSignature(token)) }),
        })
      } catch {
        // The comment already carries the newest failure.
      }
      return existingTaskId
    }

    try {
      const response = await fetch('https://astrid.cc/api/v1/tasks', {
        method: 'POST',
        headers: {
          'X-OAuth-Token': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          listIds: [CONFIG.astridListId],
          title,
          description,
          priority: 3, // High priority for build failures
        }),
      })

      if (!response.ok) {
        console.error(`\n❌ Failed to create Astrid task: ${response.status}`)
        return null
      }

      const data = await response.json()
      const taskId = data.task?.id || data.id

      console.log(`\n✅ Created Astrid task: ${taskId}`)
      console.log(`   View at: https://astrid.cc/task/${taskId}`)

      return taskId
    } catch (error) {
      console.error('\n❌ Error creating Astrid task:', error)
      return null
    }
  }

  /**
   * Add a comment to an existing task
   */
  private async addTaskComment(
    taskId: string,
    failedChecks: CheckResult[],
    fixAttempts: FixAttempt[]
  ): Promise<void> {
    const token = await this.getAstridToken()
    if (!token) return

    const comment = `## New Failure Occurrence

**Time**: ${new Date().toISOString()}${ciRunUrl(process.env) ? `\n**Run**: ${ciRunUrl(process.env)}` : ''}

### Failed Checks
${failedChecks
  .map(
    (c) => `#### ❌ ${c.name}
\`\`\`
${formatFailureOutput(c.output)}
\`\`\``
  )
  .join('\n\n')}

### Fix Attempts
${fixAttempts.length > 0 ? fixAttempts.map((f) => `- ${f.check}: ${f.success ? '✅' : '❌'}`).join('\n') : '_None_'}

---
*Auto-generated by predeploy script*`

    try {
      await fetch(`https://astrid.cc/api/v1/tasks/${taskId}/comments`, {
        method: 'POST',
        headers: {
          'X-OAuth-Token': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          content: comment,
          type: 'TEXT',
          ...(await agentSignature(token)),
        }),
      })
      console.log(`   Added comment to existing task`)
    } catch {
      // Ignore comment errors
    }
  }

  /**
   * Mark a task as resolved
   */
  async resolveTask(taskId: string, note = ''): Promise<void> {
    const token = await this.getAstridToken()
    if (!token) return

    const comment = `## ✅ Issue Resolved

All predeploy checks are now passing.${note ? `\n\n${note}` : ''}

**Resolved at**: ${new Date().toISOString()}

---
*Auto-resolved by predeploy script*`

    try {
      // Add resolution comment
      await fetch(`https://astrid.cc/api/v1/tasks/${taskId}/comments`, {
        method: 'POST',
        headers: {
          'X-OAuth-Token': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          content: comment,
          type: 'TEXT',
          ...(await agentSignature(token)),
        }),
      })

      // Mark as complete
      await fetch(`https://astrid.cc/api/v1/tasks/${taskId}`, {
        method: 'PATCH',
        headers: {
          'X-OAuth-Token': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ completed: true, ...(await agentSignature(token)) }),
      })

      console.log(`\n✅ Resolved Astrid task: ${taskId}`)
    } catch {
      // Ignore resolution errors
    }
  }

  /**
   * Print summary report
   */
  private printSummary(): void {
    const totalDuration = Date.now() - this.startTime
    const passed = this.results.filter((r) => r.passed)
    const failed = this.results.filter((r) => !r.passed)

    console.log('\n' + '═'.repeat(60))
    console.log('📋 PREDEPLOY SUMMARY')
    console.log('═'.repeat(60))

    console.log(`\n⏱️  Total Duration: ${(totalDuration / 1000).toFixed(1)}s`)
    console.log(`✅ Passed: ${passed.length}/${this.results.length}`)
    console.log(`❌ Failed: ${failed.length}/${this.results.length}`)

    if (this.fixAttempts.length > 0) {
      const successfulFixes = this.fixAttempts.filter((f) => f.success)
      console.log(`🔧 Auto-fixes: ${successfulFixes.length}/${this.fixAttempts.length} successful`)
    }

    // Say that contention happened even though the stage is green, so a run
    // that needed rescuing does not look identical to one that did not
    // (task d036295d).
    const recovered = this.results.filter((r) => r.recoveredFromStarvation)
    if (recovered.length > 0) {
      console.log('\n🔁 Recovered from worker starvation (not a test failure):')
      recovered.forEach((r) => console.log(`   ${r.name}: ${r.recoveredFromStarvation}`))
    }

    // Show test statistics for all test checks
    const checksWithStats = this.results.filter((r) => r.testStats)
    if (checksWithStats.length > 0) {
      console.log('\n📊 Test Results:')
      checksWithStats.forEach((r) => {
        const stats = r.testStats!
        const icon = r.passed ? '✅' : '❌'
        console.log(`   ${icon} ${r.name}: ${this.formatTestStats(stats)}`)
      })

      // Show totals if multiple test suites
      if (checksWithStats.length > 1) {
        const totals = checksWithStats.reduce(
          (acc, r) => {
            acc.passed += r.testStats!.passed
            acc.failed += r.testStats!.failed
            acc.skipped += r.testStats!.skipped
            acc.total += r.testStats!.total
            return acc
          },
          { passed: 0, failed: 0, skipped: 0, total: 0 }
        )
        console.log(`   ─────────────────────────────────`)
        console.log(`   📈 Total: ${this.formatTestStats(totals)}`)
      }
    }

    if (failed.length > 0) {
      console.log('\n❌ Failed Checks:')
      failed.forEach((r) => {
        let line = `   - ${r.name}${r.autoFixable ? ' (auto-fixable)' : ''}`
        if (r.timedOut) {
          line += ` — TIMED OUT at ${(r.timeoutMs / 1000).toFixed(0)}s (not a failure)`
        }
        if (r.testStats && r.testStats.failed > 0) {
          line += ` [${r.testStats.failed} test failures]`
        }
        console.log(line)
      })
    }

    console.log('\n' + '═'.repeat(60))

    if (failed.length === 0) {
      console.log('🎉 ALL CHECKS PASSED - Ready to deploy!')
    } else {
      console.log('🚫 PREDEPLOY FAILED - Fix issues before deploying')
    }

    console.log('═'.repeat(60) + '\n')
  }

  /**
   * Main execution loop with self-healing
   */
  async run(options: { dryRun?: boolean; ci?: boolean } = {}): Promise<boolean> {
    console.log('🚀 Self-Healing Predeploy Starting...')
    console.log(`   Max retries: ${CONFIG.maxRetries}`)
    console.log(`   Create tasks: ${CONFIG.createTasks}`)
    if (options.dryRun) console.log('   Mode: DRY RUN (no fixes)')
    if (options.ci) console.log('   Mode: CI (strict)')

    const checks = getChecks()
    let failedChecks: CheckResult[] = []
    let allPassedResults: CheckResult[] = [] // Keep track of all passed results

    for (let attempt = 1; attempt <= CONFIG.maxRetries; attempt++) {
      console.log(`\n${'─'.repeat(40)}`)
      console.log(`📍 Attempt ${attempt}/${CONFIG.maxRetries}`)
      console.log('─'.repeat(40))

      // Run all checks (or just previously failed ones on retry)
      const checksToRun = attempt === 1 ? checks : checks.filter((c) =>
        failedChecks.some((f) => f.name === c.name)
      )

      const currentResults: CheckResult[] = []
      for (const check of checksToRun) {
        const result = this.runCheck(check)
        currentResults.push(result)
      }

      // Collect passed results from this attempt
      const newlyPassed = currentResults.filter((r) => r.passed)
      allPassedResults = [
        ...allPassedResults.filter((r) => !checksToRun.some((c) => c.name === r.name)),
        ...newlyPassed,
      ]

      // Build complete results list (all passed + current failed)
      failedChecks = currentResults.filter((r) => !r.passed)
      this.results = [...allPassedResults, ...failedChecks]

      if (failedChecks.length === 0) {
        console.log('\n✅ All checks passed!')
        break
      }

      // A fix command cannot start either when no check could (AWTD-1655);
      // retrying only repeats the same instant failures.
      if (isEnvironmentLaunchFailure(failedChecks)) {
        console.log('\n⚙️  No check could start - this machine cannot launch processes right now, not a code failure')
        break
      }

      // Attempt auto-fixes if not dry run and not last attempt
      if (!options.dryRun && attempt < CONFIG.maxRetries) {
        const fixableChecks = failedChecks.filter((r) => r.autoFixable && r.fixCommand)

        if (fixableChecks.length > 0) {
          console.log(`\n🔧 Attempting ${fixableChecks.length} auto-fix(es)...`)

          for (const check of fixableChecks) {
            const fixResult = this.attemptFix(check)
            this.fixAttempts.push(fixResult)
          }
        } else {
          console.log('\n⚠️  No auto-fixable checks found')
          break // Exit loop early if nothing can be fixed
        }
      }
    }

    this.printSummary()

    // Create/update Astrid task if still failing; close it once green again
    if (failedChecks.length > 0 && (options.ci || CONFIG.createTasks)) {
      await this.createAstridTask(failedChecks, this.fixAttempts)
    } else if (failedChecks.length === 0 && !options.dryRun) {
      await this.closeReportTasks()
    }

    // Exit with error code in CI mode
    if (options.ci && failedChecks.length > 0) {
      process.exit(1)
    }

    return failedChecks.length === 0
  }
}

// CLI entry point
async function main() {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry') || args.includes('-d')
  const ci = args.includes('--ci')

  const predeploy = new SelfHealingPredeploy()
  const success = await predeploy.run({ dryRun, ci })

  if (!success && !ci) {
    process.exit(1)
  }
}

// Only run when invoked as a script. Without this guard, importing this module
// (e.g. from a vitest test for formatFailureOutput) would re-trigger the full
// predeploy run — which itself spawns vitest, leading to an infinite spawn loop.
const invokedAsScript = process.argv[1] && /predeploy-self-healing\.ts$/.test(process.argv[1])
if (invokedAsScript) {
  main().catch((error) => {
    console.error('Fatal error:', error)
    process.exit(1)
  })
}

export { SelfHealingPredeploy, CONFIG }
