/**
 * Which legacy `/api/*` hits the middleware beacons (task f9ba26b3, ADEV-660).
 *
 * Split from `lib/legacy-api-usage.ts` because that file is imported by the
 * browser (`lib/web-vitals.ts`), and the generated route list below must stay
 * out of the initial JS. This file is for the edge runtime only: its imports
 * are Prisma-free (tests/middleware/middleware-edge-safety.test.ts).
 */
import { LEGACY_API_ROUTE_PATTERNS } from '@/lib/legacy-api-routes.generated'
import { normalizeLegacyRoute } from '@/lib/legacy-api-usage'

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
