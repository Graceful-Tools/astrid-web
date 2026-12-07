/**
 * ADEV-654 — a stale OAuth secret failed every cloud slot with only "exit code 1".
 * The rotate script now proves a dry_run preflight passes before it reports success.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

describe('rotate script verifies the rotation (ADEV-654)', () => {
  const script = readFileSync(join(process.cwd(), 'scripts/rotate-astrid-oauth-secret.sh'), 'utf8')
  it('dispatches a dry_run agent-run and fails on a bad preflight', () => {
    expect(script).toContain('gh workflow run agent-run.yml')
    expect(script).toContain('dry_run=true')
    expect(script).toContain('--exit-status')
    expect(script).toContain('exit 1')
  })
})
