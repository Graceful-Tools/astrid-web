/**
 * ADEV-1467: the SDK test that needs real Windows runs on Windows, and a job that skipped it is red.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const yaml = createRequire(import.meta.url)('js-yaml')
const root = process.cwd()
const sdk = join(root, 'packages/astrid-sdk')
const TITLE = 'leaves nobody else on the folder, on real Windows (ADEV-1367)'

describe('ADEV-1467: require-test-passed', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'adev-1467-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  function check(tests: Array<{ title: string; status: string }>) {
    const report = join(dir, 'report.json')
    writeFileSync(report, JSON.stringify({ success: true, testResults: [{ assertionResults: tests }] }))
    return spawnSync(process.execPath, [join(sdk, 'scripts/require-test-passed.mjs'), report, TITLE], { encoding: 'utf8' })
  }

  it('passes only when the test ran and passed', () => {
    expect(check([{ title: 'another', status: 'passed' }, { title: TITLE, status: 'passed' }]).status).toBe(0)
  })

  it.each(['skipped', 'pending', 'todo', 'failed'])('fails when the test was %s', status => {
    const result = check([{ title: 'another', status: 'passed' }, { title: TITLE, status }])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(status)
  })

  it('fails when the test is missing or the report is', () => {
    expect(check([{ title: 'another', status: 'passed' }]).stderr).toContain('missing')
    const none = spawnSync(process.execPath, [join(sdk, 'scripts/require-test-passed.mjs'), join(dir, 'none.json'), TITLE])
    expect(none.status).not.toBe(0)
  })
})

describe('ADEV-1467: the Windows job', () => {
  const workflow = yaml.load(readFileSync(join(root, '.github/workflows/sdk-windows.yml'), 'utf8'))

  it('runs on pull requests that touch the SDK, on a pinned Windows', () => {
    expect(Object.keys(workflow.on)).toEqual(['pull_request'])
    // .nvmrc too: it chooses the Node version this job runs.
    expect(workflow.on.pull_request.paths).toEqual(expect.arrayContaining(['packages/astrid-sdk/**', '.nvmrc']))
    expect(workflow.jobs.windows['runs-on']).toMatch(/^windows-\d{4}$/)
  })

  it('can only read, and holds no secrets', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' })
    expect(workflow.jobs.windows).not.toHaveProperty('permissions')
    expect(workflow.jobs.windows).not.toHaveProperty('environment')
    // Any expression that names them, so toJSON(secrets) counts as well as secrets.NAME.
    const expressions = JSON.stringify(workflow).match(/\$\{\{.*?\}\}/g) ?? []
    expect(expressions.length).toBeGreaterThan(0)
    expect(expressions.filter(expression => /\bsecrets\b/i.test(expression))).toEqual([])
  })

  it('requires the test by the title it has', () => {
    const required = workflow.jobs.windows.steps.find((step: { run?: string }) => step.run?.includes('require-test-passed'))
    expect(required.run).toContain(`"${TITLE}"`)
    expect(required).not.toHaveProperty('if')
    expect(required).not.toHaveProperty('continue-on-error')
    expect(readFileSync(join(sdk, 'src/chat-windows.test.ts'), 'utf8')).toContain(`'${TITLE}'`)
  })
})
