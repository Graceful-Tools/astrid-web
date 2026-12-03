/**
 * ADEV-523: GitHub runs Dependabot-triggered workflows with Dependabot secrets
 * only, so the jobs that need the model token or the preview Vercel token could
 * only fail on Dependabot's PRs, and no web Dependabot PR could go green. The
 * decision (option 1) was to skip those jobs on Dependabot's PRs, never to
 * copy the tokens into Dependabot secrets.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'

const read = (file: string) => readFileSync(`.github/workflows/${file}`, 'utf8')

/** The lines of one job, from its key to the next top-level job key. */
function job(source: string, name: string): string {
  const start = source.indexOf(`\n  ${name}:\n`)
  expect(start, `job ${name}`).toBeGreaterThan(-1)
  const rest = source.slice(start + 1)
  const next = rest.slice(1).search(/\n  [a-z][a-z0-9-]*:\n/)
  return next === -1 ? rest : rest.slice(0, next + 1)
}

/** The job-level `if:` (four-space indent), not a step's. */
function jobIf(block: string): string {
  return block.match(/^ {4}if: (.*)$/m)?.[1] ?? ''
}

const NOT_DEPENDABOT = "github.event.pull_request.user.login != 'dependabot[bot]'"

describe('Dependabot PRs skip the jobs that need secrets they never get (ADEV-523)', () => {
  it('agent-security-review skips Dependabot PRs', () => {
    expect(jobIf(job(read('agent-security-review.yml'), 'agent-security-review'))).toBe(NOT_DEPENDABOT)
  })

  it('deploy-preview still needs a good build, and skips Dependabot PRs', () => {
    const condition = jobIf(job(read('preview-deployment.yml'), 'deploy-preview'))
    expect(condition).toContain("needs.build-test.outputs.build-success == 'true'")
    expect(condition).toContain(NOT_DEPENDABOT)
  })

  it('the build and test job still runs on Dependabot PRs', () => {
    expect(job(read('preview-deployment.yml'), 'build-test')).not.toContain('dependabot')
  })
})
