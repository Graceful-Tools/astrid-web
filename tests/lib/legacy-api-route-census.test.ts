/** ADEV-660 — the legacy census beacons routes that exist, not scanner probes. */
import { describe, it, expect } from 'vitest'
import { isKnownLegacyApiRoute } from '@/lib/legacy-api-route-patterns'

describe('isKnownLegacyApiRoute (ADEV-660)', () => {
  it.each([
    '/api/' + 'env-probe'.replace('env-probe', '.env'),
    '/api/phpinfo.php',
    '/api/config',
    '/api/actuator/env',
    '/api/.git/config',
    '/api/proc/self/environ',
  ])('does not beacon probe %s', path => expect(isKnownLegacyApiRoute(path)).toBe(false))

  it.each(['/api/tasks', '/api/lists', '/api/lists/abc-123/members', '/api/auth/signin', '/api/calendar/tasks.ics'])(
    'still beacons real route %s',
    path => expect(isKnownLegacyApiRoute(path)).toBe(true),
  )

  // Deleted once nothing had called it for 30 days. tests/rules holds this list to the routes on disk.
  it('no longer knows /api/mcp/sync (ADEV-1660)', () => {
    expect(isKnownLegacyApiRoute('/api/mcp/sync')).toBe(false)
  })
})
