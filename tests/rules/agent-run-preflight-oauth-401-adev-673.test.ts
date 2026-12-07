import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// ADEV-673: when the agent environment's OAuth secret is stale, preflight must name the
// cause instead of failing every slot with an unexplained "QUEUE: unknown".
const root = join(__dirname, '..', '..')
const workflow = readFileSync(join(root, '.github/workflows/agent-run.yml'), 'utf8')

function preflightStep(): string {
  const start = workflow.indexOf('- name: Queue and inbox preflight')
  expect(start).toBeGreaterThan(-1)
  const next = workflow.indexOf('\n      - name:', start + 1)
  return workflow.slice(start, next === -1 ? undefined : next)
}

describe('agent-run preflight reports a rejected OAuth client (ADEV-673)', () => {
  const step = preflightStep()

  it('wraps the queue status script and greps its log for a 401', () => {
    expect(step).toContain('queue_status() {')
    expect(step).toContain("grep -q 'OAuth token request failed: HTTP 401'")
    expect(step).toContain('::error::OAuth client rejected (401): the agent env secret is stale')
  })

  it('routes every preflight queue check through the wrapper', () => {
    const bare = step.match(/^\s*npx tsx scripts\/agent-queue-status\.ts/gm) ?? []
    // the only direct call left is the one inside queue_status itself
    expect(bare).toHaveLength(1)
    expect(step.match(/^\s*queue_status --agent/gm)).toHaveLength(2)
  })

  it('points at a runbook heading that exists', () => {
    const fleet = readFileSync(join(root, 'docs/AGENT_FLEET.md'), 'utf8')
    expect(fleet).toContain('### Rotating the Astrid OAuth client secret')
  })
})
