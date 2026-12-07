/**
 * RULE — ADEV-660. `LEGACY_API_ROUTE_PATTERNS` must list exactly the route
 * handlers under `app/api` outside `/api/v1`, so the legacy census beacons real
 * routes and nothing else.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { LEGACY_API_ROUTE_PATTERNS } from '@/lib/legacy-api-route-patterns'

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return walk(full)
    return entry.name === 'route.ts' ? [full] : []
  })
}

describe('LEGACY_API_ROUTE_PATTERNS (ADEV-660)', () => {
  it('matches the routes on disk, excluding /api/v1', () => {
    const root = join(process.cwd(), 'app')
    const onDisk = walk(join(root, 'api'))
      .map(file => '/' + relative(root, dirname(file)).split(sep).join('/'))
      .filter(route => !route.startsWith('/api/v1/'))
      .sort()
    expect([...LEGACY_API_ROUTE_PATTERNS].sort()).toEqual(onDisk)
  })
})
