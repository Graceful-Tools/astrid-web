/**
 * ADEV-405: GitHub refuses to move `prod` whenever the deployed commits change
 * .github/workflows/ (the job token has no `workflows` permission). Production is
 * live and health-checked by then, and the ship bot reads the served commit from
 * /api/health, so a refused pointer push must warn, not fail a successful deploy.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const yaml = require('js-yaml')

describe('a refused prod pointer push warns instead of failing the deploy (ADEV-405)', () => {
  const workflow = yaml.load(readFileSync('.github/workflows/production-deployment.yml', 'utf8')) as {
    jobs: Record<string, { steps: { name?: string; run?: string }[] }>
  }
  const step = workflow.jobs['advance-prod-branch'].steps.find(s => s.name === 'Point prod at the deployed commit')

  it('still tries to advance prod', () => {
    expect(step?.run).toContain('bash scripts/advance-prod-branch.sh "$GITHUB_SHA"')
  })

  it('turns a refusal into a warning', () => {
    expect(step?.run).toMatch(/if ! bash scripts\/advance-prod-branch\.sh/)
    expect(step?.run).toMatch(/::warning/)
  })
})
