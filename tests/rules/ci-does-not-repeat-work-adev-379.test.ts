/**
 * ADEV-379: CI stops repeating work. A new push to a PR cancels the superseded run of the
 * heavy workflows, docs-only PRs skip browser tests, and the preview build does not repeat
 * the typecheck and lint that unit-tests.yml runs on every PR.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const yaml = require('js-yaml')
const load = (name: string) => yaml.load(readFileSync(`.github/workflows/${name}`, 'utf8')) as Record<string, any>
const triggers = (wf: Record<string, any>) => wf.on ?? wf[true as unknown as string]

describe('CI does not repeat work (ADEV-379)', () => {
  it.each(['e2e-tests.yml', 'security-gates.yml', 'preview-deployment.yml'])('%s cancels a superseded PR run', name => {
    const wf = load(name)
    expect(wf.concurrency?.group).toMatch(/pull_request\.number/)
    expect(String(wf.concurrency?.['cancel-in-progress'])).toMatch(/true|pull_request/)
  })

  it('a docs-only PR runs no browser tests', () => {
    expect(triggers(load('e2e-tests.yml')).pull_request['paths-ignore']).toEqual(expect.arrayContaining(['**/*.md', 'docs/**']))
  })

  it('the preview build neither repeats typecheck and lint nor filters on files that no longer exist', () => {
    const source = readFileSync('.github/workflows/preview-deployment.yml', 'utf8')
    expect(source).not.toMatch(/run: npm run typecheck\b/)
    expect(source).not.toMatch(/run: npm run lint\b/)
    const paths: string[] = triggers(load('preview-deployment.yml')).pull_request.paths
    expect(paths).toContain('next.config.mjs')
    expect(paths).not.toContain('next.config.js')
  })
})
