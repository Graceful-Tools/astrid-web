/**
 * Initial-JS budget over Next's per-route bundle stats (AWTD-1593).
 *
 * `next build` (16.x, Turbopack) writes `.next/diagnostics/route-bundle-stats.json`:
 * one row per route with its first-load chunk paths and their UNCOMPRESSED total.
 * The budget in docs/PERFORMANCE_BUDGETS.md is compressed, so this gzips each chunk
 * (zlib default level, a chunk shared by many routes is read once) and sums per route.
 *
 * Two numbers, two jobs:
 * - TARGET_KIB is the budget the docs state. Routes over it are reported, not failed,
 *   while the shell is still over it everywhere.
 * - CEILING_KIB is a ratchet at the heaviest route's measured size. It fails the build
 *   when any route grows past it, and the check says when it can be lowered. Lower it
 *   whenever it can; never raise it to make a red check green.
 *
 * The ceiling by itself fails only `main`. A change over it is compared with the commit it sits
 * on (`baseCommitOf`) and fails for its own growth only (ADEV-1594): each time `main` filled the
 * ceiling, the next unrelated PR went red.
 */

export const TARGET_KIB = 250

/**
 * KiB of slack over the measurement: CI builds with different public env values than a
 * laptop, which moves the inlined strings by a few hundred bytes.
 */
export const NOISE_KIB = 1

/** What a change may add to a route that is over the ceiling. Both sides are built on one machine. */
export const ALLOWANCE_KIB = 0.5

/**
 * Measured 2026-11-27 after the Tailwind 4 migration (ADEV-334): tailwind-merge 3 added
 * ~2.2 KiB, and the browser bundle's `pino` became a console shim (lib/pino-browser.ts, -4.2
 * KiB). Heaviest route `/[locale]/admin/analytics` at 358.3 KiB gzipped locally, ~0.6 KiB
 * more on CI; rounded up to a whole KiB, plus NOISE_KIB.
 * (362 → 360; 2026-11-13 set 362, AWTD-1604 389, AWTD-1593 405.)
 *
 * 2026-12-08 (ADEV-730): the minor-and-patch group (Next 16.4.6 → 16.5.0, lucide-react,
 * tailwind-merge, recharts, next-intl) grew the shared first load of every route by ~4 KiB with
 * no app code changed. Heaviest route `/[locale]/lists/[listId]` measured 364.3 KiB on CI;
 * rounded up plus NOISE_KIB. Lower it when a later bump or a split gives the room back.
 *
 * 2026-12-09 (ADEV-705): quick-add's parser and its keyword tables for every language moved out of
 * the task view's first load (lib/parse-task-input.ts, loaded when a task is created), which paid
 * for bulk selection and returned ~2 KiB. Heaviest route `/[locale]/lists/[listId]` measured
 * 362.2 KiB locally (main was 364.5); rounded up plus NOISE_KIB.
 *
 * 2026-12-12 (ADEV-847): main sat at exactly 364.0 KiB on CI, so a PR adding a few bytes to the
 * list header failed. The Agent Instructions dialog's body (Radix Dialog, its scroll lock and
 * focus trap) now loads through next/dynamic on first open. `/[locale]/lists/[listId]` went
 * 363.3 → 361.0 KiB locally; rounded up plus NOISE_KIB.
 *
 * 2026-12-15 (ADEV-911): the #1370 minor-and-patch bump took main to 364.1 KiB on CI. The sidebar's
 * notification bell imported Radix Popover statically, which put Popover, its floating-ui
 * positioning, focus scope and scroll lock in every TaskManager route. The bell's popover now loads
 * with import() after hydration. `/[locale]/lists/[listId]` went 364.1 → 337.8 KiB locally; rounded
 * up plus NOISE_KIB.
 *
 * 2026-12-22 (ADEV-1082): the #1439 minor-and-patch bump (react-virtual 3.14.34 → 3.15.4, +1.2 KiB)
 * took main to 340.2 KiB on CI. MainContent imported VirtualizedTaskList statically although it
 * draws only past 150 tasks; it now loads through lazy-panels' LazyVirtualizedTaskList, as the board
 * column already did. `/[locale]/lists/[listId]` went 339.5 → 326.3 KiB locally; rounded up plus
 * NOISE_KIB.
 *
 * 2026-12-23 (ADEV-1088): every route shipped tokens.resolved.json whole, theme colours and all, for
 * a few durations and distances. Client code now reads tokens.client.json. `/[locale]/lists/[listId]`
 * went 326.7 → 323.9 KiB locally; 328.5 → 327.0 KiB on CI (with
 * main's row swipe merged in between), so the ceiling stays.
 *
 * 2026-12-29 (ADEV-1494): main reached 328.0 KiB, a few bytes over, on CI and locally. The in-app
 * reminders wrapped the task view although they draw nothing until one fires; they now load
 * through lazy-panels' LazyReminderHost. `/[locale]/lists/[listId]` went 328.0 → 325.2 KiB
 * locally; rounded up plus NOISE_KIB.
 *
 * 2026-12-29 (ADEV-1496): the measurement code (Next's `web-vitals` and our reporter, Vercel
 * Analytics, Speed Insights) now loads after hydration. `/[locale]/lists/[listId]` went 327.9 →
 * 322.0 KiB on a cloud runner, and 319.2 KiB with ADEV-1494 merged in; rounded up plus NOISE_KIB.
 *
 * 2026-12-31 (ADEV-1611): main reached 321.4 KiB. Next loads the error and 404 pages with every
 * route, and each imported next/link for one "go home" link; they now use a plain <a>.
 * `/[locale]/lists/[listId]` went 321.4 → 314.9 KiB on a cloud runner; rounded up plus NOISE_KIB.
 */
export const CEILING_KIB = 316

export interface RouteBundleStat {
  route: string
  firstLoadUncompressedJsBytes: number
  firstLoadChunkPaths: string[]
}

export interface RouteSize {
  route: string
  rawBytes: number
  gzipBytes: number
}

export interface BudgetVerdict {
  ok: boolean
  heaviest: RouteSize | undefined
  overCeiling: RouteSize[]
  overTarget: RouteSize[]
  /** Set when the ceiling could come down by a whole KiB or more. */
  lowerCeilingTo: number | undefined
}

export const kib = (bytes: number) => bytes / 1024

export function measureRoutes(
  stats: RouteBundleStat[],
  gzipSizeOf: (chunkPath: string) => number,
): RouteSize[] {
  const cache = new Map<string, number>()
  const sizeOf = (chunkPath: string) => {
    let size = cache.get(chunkPath)
    if (size === undefined) {
      size = gzipSizeOf(chunkPath)
      cache.set(chunkPath, size)
    }
    return size
  }
  return stats
    .map((row) => ({
      route: row.route,
      rawBytes: row.firstLoadUncompressedJsBytes,
      gzipBytes: [...new Set(row.firstLoadChunkPaths)].reduce((sum, p) => sum + sizeOf(p), 0),
    }))
    .sort((a, b) => b.gzipBytes - a.gzipBytes)
}

export function judge(
  sizes: RouteSize[],
  { ceilingKib = CEILING_KIB, targetKib = TARGET_KIB } = {},
): BudgetVerdict {
  const heaviest = sizes.reduce<RouteSize | undefined>(
    (max, s) => (!max || s.gzipBytes > max.gzipBytes ? s : max),
    undefined,
  )
  const overCeiling = sizes.filter((s) => kib(s.gzipBytes) > ceilingKib)
  const overTarget = sizes.filter((s) => kib(s.gzipBytes) > targetKib)
  const measuredCeiling = heaviest ? Math.ceil(kib(heaviest.gzipBytes)) + NOISE_KIB : 0
  return {
    ok: overCeiling.length === 0,
    heaviest,
    overCeiling,
    overTarget,
    lowerCeilingTo: heaviest && measuredCeiling < ceilingKib ? measuredCeiling : undefined,
  }
}

/** The over-ceiling routes this change grew. A route the base does not have is held to its heaviest. */
export function grownPastBase(
  overCeiling: RouteSize[],
  base: RouteSize[],
  allowanceKib = ALLOWANCE_KIB,
): RouteSize[] {
  const heaviest = Math.max(0, ...base.map((s) => s.gzipBytes))
  return overCeiling.filter((s) => {
    const before = base.find((b) => b.route === s.route)?.gzipBytes ?? heaviest
    return kib(s.gzipBytes - before) > allowanceKib
  })
}

/**
 * The commit this build adds to, or undefined when the absolute ceiling applies: on `main`
 * itself, or when git cannot say.
 *
 * A pull request's checkout and a `ship-batch/` branch (scripts/lib/ship-batch.ts) are merges
 * whose first parent is what was there before. It is read from the commit itself because CI's
 * checkout is one commit deep, where `HEAD^1` does not resolve.
 */
export function baseCommitOf(
  env: Record<string, string | undefined>,
  git: (args: string[]) => string,
): string | undefined {
  try {
    // git before the variable: a cloud agent's run started on main but works its own branch.
    const checkedOut = git(['rev-parse', '--abbrev-ref', 'HEAD']).trim()
    const detached = checkedOut === 'HEAD'
    const branch = detached ? env.GITHUB_REF_NAME ?? '' : checkedOut
    if (branch === 'main') return undefined
    if (env.GITHUB_EVENT_NAME === 'pull_request' || branch.startsWith('ship-batch/')) {
      return /^parent ([0-9a-f]{40})$/m.exec(git(['cat-file', '-p', 'HEAD']))?.[1]
    }
    const base = git(['merge-base', 'origin/main', 'HEAD']).trim()
    // Detached at main's own commit is main.
    return detached && base === git(['rev-parse', 'HEAD']).trim() ? undefined : base
  } catch {
    return undefined
  }
}
