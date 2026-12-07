/**
 * RULE — ADEV-660. The legacy census beacons only `/api/*` paths a route
 * handler exists for. The list is generated from `app/api/**\/route.ts`; this
 * keeps it in sync with disk, like credential-segments-are-collapsed.
 */
import { describe, it, expect } from 'vitest'
import { LEGACY_API_ROUTE_PATTERNS } from '@/lib/legacy-api-routes.generated'
import { scanLegacyApiRoutes } from '../../scripts/lib/legacy-api-route-scan'

describe('legacy API route list (ADEV-660)', () => {
  it('matches the route handlers on disk (run `npm run generate:legacy-api-routes`)', () => {
    expect([...LEGACY_API_ROUTE_PATTERNS]).toEqual(scanLegacyApiRoutes())
  })
})
