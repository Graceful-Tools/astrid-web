/**
 * ADEV-488 — cloud runs never renewed their own claim.
 *
 * `scripts/heartbeat-held-claims.ts` renews only claims stamped since ASTRID_RUN_STARTED_AT
 * (scripts/lib/held-claims.ts). agent-run.yml set that stamp in the agent step, AFTER the claim
 * step had claimed, so the run's own claim was always older than the stamp and never renewed. The
 * lease lapsed at 15 minutes and a second worker built the same task (#1143 / #1145, 2026-11-29).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { claimsToRenew } from '@/scripts/lib/held-claims'

const workflow = readFileSync(join(process.cwd(), '.github/workflows/agent-run.yml'), 'utf8')
const lines = workflow.split('\n')
const lineOf = (needle: string | RegExp) =>
  lines.findIndex(line => (typeof needle === 'string' ? line.includes(needle) : needle.test(line)))

describe('agent-run stamps the run start before it claims (ADEV-488)', () => {
  it('writes ASTRID_RUN_STARTED_AT to GITHUB_ENV before claim-next runs', () => {
    const stamp = lineOf(/ASTRID_RUN_STARTED_AT=.*>> "\$\{GITHUB_ENV\}"/)
    const claim = lineOf('scripts/claim-next-fixall-task.ts --agent')
    expect(stamp).toBeGreaterThan(-1)
    expect(claim).toBeGreaterThan(-1)
    expect(stamp).toBeLessThan(claim)
  })

  it('no later step re-stamps it with the current time', () => {
    const restamps = lines.filter(line => /export ASTRID_RUN_STARTED_AT="\$\(date/.test(line))
    expect(restamps).toEqual([])
    const keeps = lines.filter(line => line.includes('export ASTRID_RUN_STARTED_AT="${ASTRID_RUN_STARTED_AT:-'))
    expect(keeps.length).toBeGreaterThanOrEqual(2)
  })

  it('a claim taken just after the stamp is renewed; one from before the run is not', () => {
    const runStartedAt = new Date('2026-11-30T00:48:50Z')
    const doing = (id: string, heartbeat: string) => ({
      id, statusRole: 'doing', completed: false, claimHolderId: 'ai-agent-claude',
      claimLeaseExpiresAt: '2026-11-30T01:03:59Z', claimHeartbeatAt: heartbeat,
    })
    const picked = claimsToRenew(
      [doing('this-run', '2026-11-30T00:48:59Z'), doing('older-session', '2026-11-30T00:30:00Z')] as never,
      { agentId: 'ai-agent-claude', runStartedAt, now: new Date('2026-11-30T00:55:00Z') },
    )
    expect(picked).toEqual(['this-run'])
  })
})
