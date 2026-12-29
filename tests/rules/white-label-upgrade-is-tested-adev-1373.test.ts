// @vitest-environment node
/**
 * RULE — ADEV-1373: an upgrade from the release partners run is tested, on a schedule, in the
 * order the guide gives. The job is easy to weaken without anyone noticing: build both sides from
 * source and it still passes, while no longer testing what a partner has.
 */
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { newDrillPeople, peopleSql } from '@/scripts/lib/white-label-drill'

const require = createRequire(import.meta.url)
const yaml = require('js-yaml') as { load(source: string): unknown }
const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

const workflow = yaml.load(read('.github/workflows/self-host.yml')) as {
  on: { schedule?: Array<{ cron: string }> }
  jobs: { upgrade: { steps: Array<{ name?: string; run?: string }> } }
}
const runs = workflow.jobs.upgrade.steps.map(step => step.run ?? '').join('\n---\n')

describe('the white label upgrade test (ADEV-1373)', () => {
  it('runs weekly', () => {
    expect(workflow.on.schedule?.[0]?.cron).toMatch(/ \* \* \d$/)
  })

  it('starts from the published release the guide documents, not from source', () => {
    expect(runs).toContain('IMAGE=ghcr.io/graceful-tools/astrid-web')
    // Or the newest published release while the documented tag is not cut yet (ADEV-1456).
    expect(runs).toContain('release="$(node scripts/upgrade-start-tag.ts)"')
    expect(runs).toContain('IMAGE_TAG=$release')
    expect(read('docs/deployment/SELF_HOSTING.md')).toMatch(/^IMAGE_TAG=\d+\.\d+\.\d+$/m)
  })

  it('seeds the old release, checks it on the migrated database, then rolls and checks again', () => {
    const order = [
      runs.indexOf('white-label-drill.ts seed'),
      runs.indexOf('run --rm --no-deps migrate'),
      runs.indexOf('white-label-drill.ts verify'),
      runs.indexOf('IMAGE_TAG=next\n'),
      runs.lastIndexOf('white-label-drill.ts verify'),
      runs.indexOf('white-label-drill.ts agents'),
    ]
    expect(order.every(at => at >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })
})

describe('the drill people (ADEV-1373)', () => {
  it('stores each key hashed, never as itself', () => {
    const people = newDrillPeople('abc123')
    const sql = peopleSql(people)
    for (const { clientSecret } of people) {
      expect(sql).not.toContain(clientSecret)
      expect(sql).toContain(createHash('sha256').update(clientSecret).digest('hex'))
    }
  })

  it('uses an address nobody can receive mail at', () => {
    expect(newDrillPeople().every(p => p.email.endsWith('@example.com'))).toBe(true)
  })
})
