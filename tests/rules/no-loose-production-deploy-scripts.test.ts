/**
 * ADEV-1658: production is deployed and migrated by production-deployment.yml,
 * not by a script somebody finds in scripts/.
 *
 * `npm run deploy:production` pushed `main` and said that deployed it, which has
 * been false since #204. Three more scripts changed a schema by hand, one with
 * `prisma db push --accept-data-loss`, so none of them passed the workflow's
 * destructive-migration guard.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

const scriptFiles = readdirSync(join(ROOT, 'scripts'), { recursive: true, encoding: 'utf8' })
  .filter(name => /\.(ts|js|mjs|sh)$/.test(name))
  .map(name => `scripts/${name}`)

/** Comment lines explain why a command is absent; only code can run it. */
const code = (path: string) =>
  read(path)
    .split('\n')
    .filter(line => !/^\s*(\/\/|\*|\/\*|#)/.test(line))
    .join('\n')

describe('no loose production deploy scripts (ADEV-1658)', () => {
  it('has no npm command that stands in for the deploy workflow', () => {
    const { scripts } = JSON.parse(read('package.json')) as { scripts: Record<string, string> }
    expect(scripts).not.toHaveProperty('deploy:production')
    expect(scripts).not.toHaveProperty('deploy:staging')
  })

  it('no script says a push deploys', () => {
    expect(scriptFiles.length).toBeGreaterThan(50)
    const claims = /automatically deploy to production|trigger automatic deployment/i
    expect(scriptFiles.filter(path => claims.test(read(path)))).toEqual([])
  })

  it('no script pushes a schema with --accept-data-loss', () => {
    expect(scriptFiles.filter(path => code(path).includes('--accept-data-loss'))).toEqual([])
  })

  it('only the build script runs `prisma migrate deploy`', () => {
    const runs = /(?:execSync|runCommand)\(\s*['"`]npx prisma migrate deploy/
    expect(scriptFiles.filter(path => runs.test(code(path)))).toEqual([
      'scripts/build-with-migrations.js',
    ])
  })

  it('the one-off production table script is gone', () => {
    expect(existsSync(join(ROOT, 'scripts/run-prod-migration.ts'))).toBe(false)
  })

  it('deploy:trigger offers only workflows that exist', () => {
    const files = [...read('scripts/trigger-workflow.ts').matchAll(/file: '([^']+)'/g)].map(m => m[1])
    expect(files).toContain('production-deployment.yml')
    expect(files.filter(file => !existsSync(join(ROOT, '.github/workflows', file)))).toEqual([])
  })
})
