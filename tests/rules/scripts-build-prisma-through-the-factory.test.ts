/**
 * AWTD-1393, ADEV-1728: repo scripts open the database in ONE place, `withScriptPrisma()` in
 * scripts/lib/script-prisma.ts.
 *
 * It takes the target URL from its caller and never uses the app's own client: operational scripts
 * choose their database on purpose (scripts/lib/database-target.ts), and a shared client must not
 * quietly choose it for them. It also closes the connections, without which a script never exits.
 */
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoFiles } from '@/tests/helpers/repo-files'

const FACTORY = 'scripts/lib/script-prisma.ts'
/** A client or a pool of its own, or the app's. */
const OWN_CONNECTION = /new (?:PrismaClient|PrismaPg|Pool)\(|\b(?:createPrisma8|getPrisma8|createPgPool|appPgPool)\(/

/** check-reuse.ts holds the pattern of its own rule. scripts/archive/ is outside every gate. */
const files = ['scripts', 'mcp', 'hooks', 'e2e']
  .flatMap(folder => repoFiles(join(process.cwd(), folder), /\.[cm]?[jt]sx?$/))
  .map(file => relative(process.cwd(), file))
  .filter(file => !file.startsWith('scripts/archive/') && file !== 'scripts/check-reuse.ts')
const opensOne = (file: string) => OWN_CONNECTION.test(readFileSync(file, 'utf8'))

describe('scripts open the database through the factory (AWTD-1393, ADEV-1728)', () => {
  it('no script opens its own connection or uses the app\'s', () => {
    expect(files.length).toBeGreaterThan(100)
    expect(files.filter(file => file !== FACTORY && opensOne(file))).toEqual([])
  })

  it('the factory opens one of its own, never the app\'s', () => {
    const source = readFileSync(FACTORY, 'utf8')
    expect(source).toContain('createPrisma8(pool)')
    expect(source).not.toMatch(/\b(?:getPrisma8|appPgPool)\(/)
    expect(source).not.toMatch(/lib\/prisma['"]/)
  })
})
