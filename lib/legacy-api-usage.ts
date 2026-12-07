/**
 * Durable telemetry for the legacy `/api/*` surface (task 641a7615).
 *
 * `lib/api-deprecation.ts` already emits `{"deprecation":"legacy-api",...}` on
 * every legacy hit. That was meant to make the retirement data-driven — "when
 * residual traffic on a route drops to zero, the route is safe to delete."
 *
 * It can't, because **Vercel's runtime logs retain a window of minutes**. The
 * best census anyone has managed is ~2 minutes / 136 lines. Acceptance asks for
 * a **≥4-week** window broken down by route × client. In the task's own words,
 * anything less is *"a guess wearing a data-driven costume."*
 *
 * So the counts have to live in our own database. This module is the pure half:
 * how a hit is bucketed, and how a window of buckets answers the only question
 * that matters — *is this route safe to delete yet?*
 *
 * Deliberately NOT here: the write path (`lib/legacy-api-usage-service.ts`,
 * which needs Prisma) and the beacon route. This file stays importable from the
 * edge runtime — its only imports are the two PRISMA-FREE credential-shape
 * leaves, `lib/invite-token-format.ts` and `lib/shortcode-format.ts`. The
 * original re-landed here died of exactly one import: middleware pulled
 * detectPlatform from analytics-events, which imports Prisma at module scope,
 * and the edge bundle failed to instantiate — every request 500'd for ~12
 * minutes (tests/middleware/middleware-edge-safety.test.ts now guards the
 * class).
 */

import { isInviteToken } from '@/lib/invite-token-format'
import { isShortcode } from '@/lib/shortcode-format'
import { LEGACY_API_ROUTE_PATTERNS } from '@/lib/legacy-api-routes.generated'

/**
 * Where the middleware beacons a hit. Must be excluded from
 * `isLegacyApiPath` — recording a legacy hit is itself an `/api/*` request, so
 * if it counted, every hit would generate a hit forever.
 */
export const LEGACY_USAGE_BEACON_PATH = '/api/internal/legacy-api-usage'

/** The observation window the acceptance criteria demand. */
export const REQUIRED_OBSERVATION_DAYS = 28

/** `/api/auth/[...nextauth]` is NextAuth's mount point. It can never be deleted. */
const NEVER_DELETABLE = ['/api/auth/']

/** Opaque id segments, so `/api/lists/<uuid>` aggregates as one route. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CUID = /^c[a-z0-9]{20,}$/i
const NUMERIC = /^\d+$/

/**
 * Share shortcodes are 8-char nanoids — bearer links to shared tasks/lists.
 * But so are real route words ("settings"), so the shape only counts right
 * after a route known to carry a shortcode: `/s/<code>` on the web surface,
 * `/api/shortcodes/<code>` and `/api/v1/shortcodes/<code>` on the API one.
 *
 * The shape itself is `isShortcode` from `lib/shortcode-format.ts`, shared with
 * the generator. Membership of this set is checked against the routes that
 * exist on disk by tests/rules/credential-segments-are-collapsed.test.ts.
 */
export const SHORTCODE_PARENTS = new Set(['s', 'shortcodes'])

/**
 * Routes whose next segment is a bearer credential WHATEVER it looks like, so
 * the segment is collapsed by position rather than by shape (AWTD-989).
 *
 * Shape-matching is not enough here, and assuming it was is how invite tokens
 * kept leaking after AWTD-984. Three generators write `Invitation.token`:
 * `lib/list-invite.ts` and `app/api/invitations/route.ts` mint
 * `inv_` + 32 hex, while `lib/placeholder-user-service.ts` minted 64 raw hex
 * with NO prefix — a shape the `inv_` matcher misses entirely, travelling in
 * the path at `/api/invitations/<token>` and `/invite/<token>`. That generator
 * now shares the others', but tokens ALREADY ISSUED keep their old shape until
 * they expire, and nothing stops the next new credential format from arriving
 * the same way.
 *
 * Position is the durable fact: whatever sits under `/invitations` or `/invite`
 * is the thing that redeems the invitation. `INVITE_TOKEN_PATTERN` stays as a
 * second net for tokens seen anywhere else.
 *
 * The same holds for self-hosted storage (AWTD-1286): the segment under
 * `/storage/uploads` IS the upload grant, and the path under `/storage/objects`
 * is a capability URL — knowing it is what lets you read the file.
 */
export const CREDENTIAL_PARENTS = new Set(['invitations', 'invite', 'uploads', 'objects'])

/**
 * One in N legacy hits is beaconed (task f9ba26b3).
 *
 * The beacon is a second HTTP request into the app that then upserts, so it was
 * roughly doubling invocations while iOS is still on legacy routes.
 */
export const BEACON_SAMPLE_RATE = 10

/**
 * (route, method) keys this instance has already beaconed at least once.
 *
 * Module scope, so it lives as long as the edge instance does. It is a cache,
 * not state: losing it on a cold start costs one extra beacon, never a wrong
 * answer.
 */
const beaconedKeys = new Set<string>()

/** Test seam — module scope would otherwise leak between cases. */
export function resetBeaconMemoryForTests(): void {
  beaconedKeys.clear()
}

function matchesPattern(pattern: string[], path: string[], p = 0, i = 0): boolean {
  if (p === pattern.length) return i === path.length
  const seg = pattern[p]
  if (seg === '**?' || seg === '**') {
    for (let k = seg === '**' ? i + 1 : i; k <= path.length; k++) {
      if (matchesPattern(pattern, path, p + 1, k)) return true
    }
    return false
  }
  if (i >= path.length) return false
  return (seg === '*' || seg === path[i]) && matchesPattern(pattern, path, p + 1, i + 1)
}

const ROUTE_PATTERNS = LEGACY_API_ROUTE_PATTERNS.map(p => p.split('/'))

/**
 * Does a route handler exist for this path (ADEV-660)? Scanners probing paths
 * like `/api/phpinfo.php` hit nothing, so counting them fills the census with
 * noise and costs a second invocation each. The patterns are generated from
 * `app/api/**` and held to disk by a rule test.
 */
export function isRealLegacyApiRoute(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, '').split('/')
  return ROUTE_PATTERNS.some(pattern => matchesPattern(pattern, path))
}

export interface BeaconDecision {
  send: boolean
  /** How many hits this beacon stands for, so sampled counts stay unbiased. */
  weight: number
}

/**
 * Should this legacy hit be beaconed, and for how many?
 *
 * Naive 1-in-N sampling would be unsafe here. summarizeLegacyUsage marks a
 * route `safeToDelete` only when it recorded ZERO hits in the window, so a
 * low-traffic route whose only hits were sampled away looks dead and gets
 * deleted. The FIRST hit for each (route, method) on each instance is therefore
 * always sent — a route with any traffic at all can never report zero — and
 * only the repeats are sampled, weighted by the rate so the totals remain
 * estimates of the truth rather than a tenth of it.
 */
export function decideLegacyBeacon(
  pathname: string,
  method: string,
  random: () => number = Math.random,
): BeaconDecision {
  if (!isRealLegacyApiRoute(pathname)) return { send: false, weight: 0 }

  // Normalised, or one task id would consume the route's guaranteed first hit
  // and every other id would be sampled.
  const key = `${method} ${normalizeLegacyRoute(pathname)}`

  if (!beaconedKeys.has(key)) {
    beaconedKeys.add(key)
    return { send: true, weight: 1 }
  }

  return random() * BEACON_SAMPLE_RATE < 1
    ? { send: true, weight: BEACON_SAMPLE_RATE }
    : { send: false, weight: 0 }
}

export interface LegacyUsageBucket {
  day: Date
  route: string
  method: string
  platform: string
}

/**
 * Collapse id segments out of a path.
 *
 * Without this, every task id is its own row and "how much traffic does
 * /api/tasks still get?" is unanswerable — you would be counting thousands of
 * distinct routes, none of which individually looks like traffic.
 */
export function normalizeLegacyRoute(pathname: string): string {
  const segments = pathname.split('/')
  return segments
    .map((segment, i) => {
      if (
        UUID.test(segment) ||
        CUID.test(segment) ||
        NUMERIC.test(segment) ||
        isInviteToken(segment)
      ) {
        return ':id'
      }

      const parent = segments[i - 1]
      if (parent === undefined) return segment

      // Under a credential-bearing route, the segment goes whatever it looks
      // like — we would rather lose a route name than keep a bearer token.
      if (segment !== '' && CREDENTIAL_PARENTS.has(parent)) {
        return ':id'
      }

      // A shortcode is only a credential in context: the 8-char shape is
      // collapsed only when the parent route is known to carry one.
      if (SHORTCODE_PARENTS.has(parent) && isShortcode(segment)) {
        return ':id'
      }

      return segment
    })
    .join('/')
}

/**
 * The (day, route, method, client) key a hit accumulates into.
 *
 * The day is UTC midnight so a "day" means the same thing regardless of where
 * the request came from — otherwise the daily counts drift against each other
 * and a 4-week window has fuzzy edges.
 */
export function legacyUsageBucket(args: {
  route: string
  method: string
  platform: string
  at: Date
}): LegacyUsageBucket {
  const day = new Date(args.at)
  day.setUTCHours(0, 0, 0, 0)

  return {
    day,
    route: normalizeLegacyRoute(args.route),
    method: args.method,
    platform: String(args.platform),
  }
}

export interface LegacyUsageRow {
  route: string
  method: string
  platform: string
  day: Date
  count: number
}

export interface LegacyRouteSummary {
  route: string
  /** Hits across the rows given (the report reads only its window). */
  total: number
  /** Last day this route was seen at all — what "zero traffic since" means. */
  lastSeen: Date | null
  byClient: Record<string, number>
  /**
   * True only when the window is genuinely empty AND we have been observing
   * long enough for that emptiness to mean anything.
   */
  safeToDelete: boolean
  reason: string
}

/**
 * Roll daily buckets up into the per-route verdict the task's acceptance
 * criteria are written against.
 *
 * The bar is deliberately hard to clear. A route is only `safeToDelete` when:
 *
 * 1. it is not the NextAuth mount, and
 * 2. no traffic landed inside the window, and
 * 3. we have been *observing* since before the window opened — otherwise
 *    "no traffic in the last 4 weeks" is indistinguishable from "we only
 *    started counting yesterday", which is exactly the mistake that made the
 *    original 2-minute sample look like evidence.
 */
export function summarizeLegacyUsage(
  rows: LegacyUsageRow[],
  options: { now: Date; windowStart?: Date; observingSince?: Date },
): LegacyRouteSummary[] {
  const windowStart =
    options.windowStart ??
    new Date(options.now.getTime() - REQUIRED_OBSERVATION_DAYS * 24 * 60 * 60 * 1000)

  const byRoute = new Map<string, LegacyUsageRow[]>()
  for (const row of rows) {
    const existing = byRoute.get(row.route)
    if (existing) existing.push(row)
    else byRoute.set(row.route, [row])
  }

  const observedDays = options.observingSince
    ? (options.now.getTime() - options.observingSince.getTime()) / (24 * 60 * 60 * 1000)
    : 0
  const windowDays =
    (options.now.getTime() - windowStart.getTime()) / (24 * 60 * 60 * 1000)

  return Array.from(byRoute.entries()).map(([route, routeRows]) => {
    const total = routeRows.reduce((sum, r) => sum + r.count, 0)

    const seen = routeRows.filter(r => r.count > 0)
    const lastSeen = seen.length
      ? new Date(Math.max(...seen.map(r => r.day.getTime())))
      : null

    const byClient: Record<string, number> = {}
    for (const row of routeRows) {
      byClient[row.platform] = (byClient[row.platform] ?? 0) + row.count
    }

    const inWindow = seen.filter(r => r.day.getTime() >= windowStart.getTime())

    let safeToDelete = false
    let reason: string

    if (NEVER_DELETABLE.some(prefix => route.startsWith(prefix))) {
      reason = 'never deletable — NextAuth mount point, web session auth runs through it'
    } else if (inWindow.length > 0) {
      const hits = inWindow.reduce((sum, r) => sum + r.count, 0)
      reason = `${hits} hit(s) inside the window; last seen ${lastSeen?.toISOString().slice(0, 10)}`
    } else if (observedDays < windowDays) {
      reason =
        `insufficient observation — the window is ${Math.round(windowDays)}d but ` +
        `telemetry has only been durable for ${Math.round(observedDays)}d. ` +
        'An empty window here means "not measured", not "no traffic".'
    } else {
      safeToDelete = true
      reason = lastSeen
        ? `no traffic since ${lastSeen.toISOString().slice(0, 10)}, across a ${Math.round(windowDays)}d window`
        : `no traffic ever recorded, across a ${Math.round(windowDays)}d window`
    }

    return { route, total, lastSeen, byClient, safeToDelete, reason }
  })
}
