import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import {
  landablePullRequests,
  protectedPathHold,
  SECURITY_REVIEW_CHECK,
  sensitivePaths,
  type PullRequestSummary,
} from '@/scripts/lib/land-and-deploy'

const green = [
  { name: 'Build & Test PR', bucket: 'pass' },
  { name: 'auto-merge', bucket: 'skipping' },
]

const at = (...paths: string[]) => paths.map(path => ({ path }))

const pr = (over: Partial<PullRequestSummary> = {}): PullRequestSummary => ({
  number: 500,
  headRefName: 'agent/claude-code/ADEV-372-x',
  cloudHandoffValid: true,
  isDraft: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  checks: green,
  files: at('lib/tasks.ts'),
  ...over,
})

describe('ADEV-372: protectedPathHold has three tiers', () => {
  it('workflow tier: .github/ waits for a person', () => {
    expect(protectedPathHold(at('.github/workflows/x.yml'))).toMatch(/human/)
  })

  it('sensitive tier: names every path the reviewer must see', () => {
    expect(
      sensitivePaths(
        at(
          'scripts/land-and-deploy.ts',
          'scripts/lib/land-and-deploy.ts',
          'scripts/check-destructive-migrations.ts',
          'scripts/lib/destructive-migrations.ts',
          'scripts/lib/cloud-handoff.ts',
          'scripts/deploy-preview.sh',
          'prisma/migrations/2026_x/migration.sql',
          'prisma/schema.prisma',
          'middleware.ts',
          'lib/api-auth-middleware.ts',
          'lib/list-permissions.ts',
          'app/api/auth/apple/route.ts',
          'package.json',
        ),
      ),
    ).toHaveLength(13)
  })

  it('ordinary tier and a lockfile-only change are not sensitive, and sensitive is no human hold', () => {
    expect(sensitivePaths(at('lib/tasks.ts', 'package-lock.json', 'components/x.tsx'))).toEqual([])
    expect(protectedPathHold(at('prisma/schema.prisma'))).toBeNull()
  })

  it('a PR touching prisma/schema.prisma waits for the review check, then lands', () => {
    const waiting = landablePullRequests([pr({ files: at('prisma/schema.prisma') })])
    expect(waiting.land).toHaveLength(0)
    expect(waiting.skipped[0].why).toMatch(/agent-security-review/)
    const reviewed = pr({
      files: at('prisma/schema.prisma'),
      checks: [...green, { name: SECURITY_REVIEW_CHECK, bucket: 'pass' }],
    })
    expect(landablePullRequests([reviewed]).land).toHaveLength(1)
  })

  it('a failing review check holds it; an ordinary PR needs no review', () => {
    const failed = pr({ files: at('middleware.ts'), checks: [...green, { name: SECURITY_REVIEW_CHECK, bucket: 'fail' }] })
    expect(landablePullRequests([failed]).land).toHaveLength(0)
    expect(landablePullRequests([pr()]).land).toHaveLength(1)
  })

  it('the workflow is the check the ship bot waits for, filtered on the sensitive paths', () => {
    const workflow = readFileSync(join(process.cwd(), '.github/workflows/agent-security-review.yml'), 'utf8')
    expect(workflow).toContain(`name: ${SECURITY_REVIEW_CHECK}`)
    expect(workflow).not.toContain('pull_request_target')
    expect(workflow).toContain('--disallowedTools "Bash,Edit,Write')
    for (const path of ['prisma/schema.prisma', 'package.json', 'lib/list-permissions.ts', 'scripts/deploy-preview.sh']) {
      expect(sensitivePaths(at(path))).toHaveLength(1)
      expect(workflow).toContain(`- '${path}'`)
    }
  })

  it('the PR-body runner marker no longer makes a PR eligible without its board handoff', () => {
    const marked = pr({ cloudHandoffValid: false, body: 'scripts/open-fixall-prs.ts' })
    expect(landablePullRequests([marked]).land).toHaveLength(0)
    const handBranch = pr({ headRefName: 'fix/awtd-1-x', body: 'scripts/open-fixall-prs.ts' })
    expect(landablePullRequests([handBranch]).land).toHaveLength(0)
    expect(landablePullRequests([handBranch], { requireRunnerMarker: false }).land).toHaveLength(1)
  })
})
