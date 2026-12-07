/**
 * ADEV-654 — a stale OAuth secret failed every cloud slot with only "exit code 1".
 * The preflight now names the cause, and the rotate script proves a dry_run preflight passes.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
const workflow = read('.github/workflows/agent-run.yml')

describe('agent-run preflight names a 401 (ADEV-654)', () => {
  it('turns an OAuth 401 into a run-level error', () => {
    expect(workflow).toContain('OAuth token request failed: HTTP 401')
    expect(workflow).toContain('::error::OAuth client rejected (401): the agent env secret is stale')
  })

  it('runs both agent-queue-status calls through the 401-aware wrapper', () => {
    expect(workflow.match(/^\s*queue_status --agent/gm)).toHaveLength(2)
  })
})

describe('rotate script verifies the rotation (ADEV-654)', () => {
  const script = read('scripts/rotate-astrid-oauth-secret.sh')
  it('dispatches a dry_run agent-run and fails on a bad preflight', () => {
    expect(script).toContain('gh workflow run agent-run.yml')
    expect(script).toContain('dry_run=true')
    expect(script).toContain('--exit-status')
    expect(script).toContain('exit 1')
  })
})
