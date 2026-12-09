/**
 * ADEV-724 — a cloud session that outlives its GitHub token still gets its PR.
 *
 * #1285 re-mints the token after the session, so "Preserve unfinished work" can push the branch.
 * But "Register finished cloud handoffs" runs `open-fixall-prs.ts --cloud-agent`, which refused to
 * open a missing PR ("Cloud worker did not open its required PR"), so finished work still had no
 * PR and no handoff (Copilot's review on #1285). The session now saves its templated body to
 * `.agent-output/pr-body-<task>.md` before `gh pr create`; the runner opens the PR from that file,
 * and only from a body that follows the repository template and names the task.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { cloudPrBodyPath, savedCloudPrBody } from '@/scripts/lib/fixall-prs'

const MARKER = 'scripts/open-fixall-prs.ts'
const task = { identifier: 'ADEV-724' }
const body = [
  '## Summary',
  'Re-mint the token ([ADEV-724](/t/ADEV-724)).',
  '',
  '## Changes',
  '- agent-run.yml',
  '',
  '## Test Plan',
  '- [x] Unit tests pass',
].join('\n')

describe('savedCloudPrBody (ADEV-724)', () => {
  it('keeps one file per task, under the git-ignored .agent-output', () => {
    expect(cloudPrBodyPath('adev-724')).toBe('.agent-output/pr-body-ADEV-724.md')
    expect(readFileSync(join(process.cwd(), '.gitignore'), 'utf8')).toMatch(/^\.agent-output\/$/m)
  })

  it('accepts a templated body that names the task', () => {
    expect(savedCloudPrBody(`${body}\n`, task, MARKER)).toBe(body)
  })

  it('refuses no file, an empty file, or a body missing a template section', () => {
    expect(savedCloudPrBody(null, task, MARKER)).toBeNull()
    expect(savedCloudPrBody('   ', task, MARKER)).toBeNull()
    expect(savedCloudPrBody(body.replace('## Test Plan', 'Testing'), task, MARKER)).toBeNull()
    expect(savedCloudPrBody(body.replace('## Summary', 'Summary: ## Summary'), task, MARKER)).toBeNull()
  })

  it("refuses a body for another task", () => {
    expect(savedCloudPrBody(body, { identifier: 'ADEV-725' }, MARKER)).toBeNull()
    expect(savedCloudPrBody(body.replaceAll('ADEV-724', 'ADEV-7240'), task, MARKER)).toBeNull()
  })

  it('refuses a body that already carries the runner marker: only the runner registers a handoff', () => {
    expect(savedCloudPrBody(`${body}\n\nCloud handoff verified by \`${MARKER}\``, task, MARKER)).toBeNull()
  })
})

describe('the runner and the prompt use it (ADEV-724)', () => {
  const script = readFileSync(join(process.cwd(), 'scripts/open-fixall-prs.ts'), 'utf8')
  const prompt = readFileSync(join(process.cwd(), '.github/agent-run-prompt.md'), 'utf8')

  it('opens a missing cloud PR from the saved body, still refusing without one', () => {
    expect(script).toContain('savedCloudPrBody(')
    expect(script).toContain('cloudPrBodyPath(')
    expect(script).toContain('refusing template-free recovery PR')
  })

  it('tells the session to save the body and open the PR from that file', () => {
    expect(prompt).toContain('.agent-output/pr-body-<task-key>.md')
    expect(prompt).toContain('--body-file')
  })
})
