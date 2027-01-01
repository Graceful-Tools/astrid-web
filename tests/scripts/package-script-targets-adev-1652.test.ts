/**
 * A `package.json` script must name a file that exists (ADEV-1652).
 *
 * Seven scripts pointed at files deleted long ago, and a setup guide still
 * recommended one of them. Nothing noticed, because npm resolves the target only
 * when somebody runs it. `npm run check:docs` now fails on it.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { missingScriptTargets, scriptFileTargets } from '@/scripts/lib/package-script-targets'

const root = process.cwd()
const scripts = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>
}).scripts

describe('package.json script targets (ADEV-1652)', () => {
  it('every script in package.json names files that exist', () => {
    expect(missingScriptTargets(root, scripts)).toEqual([])
  })

  it('reports a missing file with the script that names it', () => {
    expect(missingScriptTargets(root, {
      'db:post-deploy': 'node scripts/no-such-file.js',
      lint: 'eslint . --cache',
      seed: 'tsx scripts/seed.ts',
    })).toEqual(['package.json -> "db:post-deploy" names scripts/no-such-file.js, which does not exist'])
  })

  it.each([
    ['./scripts/a.sh', ['scripts/a.sh']],
    ['tsx --env-file=.env.local scripts/a.ts --flag', ['scripts/a.ts']],
    ['node scripts/a.mjs && next build', ['scripts/a.mjs']],
    ['tsx scripts/a.ts --strict && tsx scripts/b.ts && npm run c', ['scripts/a.ts', 'scripts/b.ts']],
    ['cd mcp && node build.js', ['mcp/build.js']],
    ['vitest run --config vitest.x.config.ts tests/a.test.ts', ['vitest.x.config.ts', 'tests/a.test.ts']],
    ['tsc -p tsconfig.x.json --noEmit', ['tsconfig.x.json']],
  ])('reads the files out of %s', (command, expected) => {
    expect(scriptFileTargets(command)).toEqual(expected)
  })

  it.each([
    'rm -rf .next node_modules package-lock.json && npm install',
    "tsx -e \"import { x } from './lib/gone.js'; x()\"",
    'npx tsc --noEmit',
  ])('does not demand a file for %s', command => {
    expect(scriptFileTargets(command)).toEqual([])
  })

  it('has no npm script that migrates the production database', () => {
    expect(scripts).not.toHaveProperty('deploy')
    expect(scripts).not.toHaveProperty('db:migrate-production')
  })
})
