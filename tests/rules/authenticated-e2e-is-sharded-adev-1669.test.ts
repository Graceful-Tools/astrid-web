/**
 * ADEV-1669: the signed-in browser suite runs in parallel shards, and `authenticated-critical`
 * reports them as one check.
 *
 * It was one job with a 30-minute limit and a normal run of 20 to 29 minutes, so a slow browser
 * install got it cancelled and the ship workflow sent finished work back. The ship workflow reads
 * the check by name (scripts/lib/ship-batch.ts), so the name has to keep meaning "all of it passed".
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { createRequire } from 'node:module'
import { BATCH_CHECKS } from '@/scripts/lib/ship-batch'

const require = createRequire(import.meta.url)
const yaml = require('js-yaml')

interface Job {
  name?: string
  if?: string
  needs?: string[]
  strategy?: { 'fail-fast'?: boolean; matrix: Record<string, unknown[]> }
  steps: Array<{ run?: string; if?: string; env?: Record<string, string> }>
}

const jobs = (yaml.load(readFileSync('.github/workflows/e2e-tests.yml', 'utf8')) as { jobs: Record<string, Job> }).jobs
const runs = (id: string) => (jobs[id]?.steps ?? []).map(step => step.run ?? '').join('\n')
const PARTS = ['authenticated-checks', 'authenticated-shard']

describe('the signed-in e2e suite is sharded (ADEV-1669)', () => {
  it('runs every shard of the count it splits into', () => {
    const shards = jobs['authenticated-shard'].strategy!.matrix.shard
    const total = Number(/--shard=\$\{\{ matrix\.shard \}\}\/(\d+)/.exec(runs('authenticated-shard'))?.[1])
    expect(total).toBeGreaterThan(1)
    expect(shards).toEqual(Array.from({ length: total }, (_, i) => i + 1))
    expect(jobs['authenticated-shard'].strategy!['fail-fast']).toBe(false)
  })

  it('keeps the check name the ship workflow reads, waiting on every part', () => {
    const job = BATCH_CHECKS.find(check => check.file === 'e2e-tests.yml')!.job
    expect(jobs[job].name ?? job).toBe(job)
    expect([...jobs[job].needs!].sort()).toEqual(PARTS)
  })

  it('fails the check when a part failed, was cancelled or was skipped', () => {
    const job = jobs['authenticated-critical']
    // Without always() the job is skipped when a part fails, and GitHub counts skipped as passing.
    expect(job.if).toMatch(/always\(\)/)
    const gate = job.steps[0]
    expect(Object.values(gate.env ?? {}).sort()).toEqual(PARTS.map(part => `\${{ needs.${part}.result }}`))
    // The last line decides the step, so it must need every part: an `||` would pass on one.
    const everyPart = Object.keys(gate.env ?? {}).map(name => `[ "$${name}" = success ]`).join(' && ')
    expect(gate.run!.trim().split('\n').at(-1)!.trim()).toBe(everyPart)
  })

  it.each([
    ['test:integration:postgres', 'authenticated-checks'],
    ['test:risk-coverage', 'authenticated-checks'],
    ['check:bundle', 'authenticated-checks'],
    ['check-playwright-flaky.ts', 'authenticated-critical'],
  ])('runs %s once, in %s, not once per shard', (command, home) => {
    expect([...PARTS, 'authenticated-critical'].filter(id => runs(id).includes(command))).toEqual([home])
  })
})
