import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()

describe('expire-stale-auth-records safety', () => {
  it('keeps mutation behind an explicit apply flag in the maintenance command', () => {
    const source = readFileSync(join(root, 'scripts/expire-stale-auth-records.ts'), 'utf8')

    expect(source).toContain("process.argv.includes('--apply')")
    // What it changes, and that a dry run changes nothing, is shown on a real database:
    // tests/integration/postgres/scripts-on-prisma8-adev-1728.test.ts
    expect(source).toContain('updateAndCount')
  })
})
