/**
 * Every workflow declares its token permissions, and installs a pinned Vercel CLI (ADEV-374).
 *
 * Without a `permissions:` block a workflow gets the repository's default token scope, which
 * is whatever the settings say today. Declaring it makes the scope reviewable in the diff.
 * A workflow-level block covers every job; otherwise each job must declare its own.
 * `vercel@latest` runs whatever was published last inside a job that holds deploy tokens.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'

const dir = join(process.cwd(), '.github/workflows')
const files = readdirSync(dir).filter(f => f.endsWith('.yml') || f.endsWith('.yaml'))

/** Job ids under `jobs:` that carry no `permissions:` of their own. */
function jobsWithoutPermissions(text: string): string[] {
  const afterJobs = text.split(/^jobs:\s*$/m)[1] ?? ''
  const blocks = afterJobs.split(/^  (?=[\w-]+:\s*$)/m).slice(1)
  return blocks.filter(b => !/^    permissions:/m.test(b)).map(b => b.split(':')[0])
}

describe('workflows declare least-privilege tokens (ADEV-374)', () => {
  it('finds the workflows at all, so a rename cannot make this vacuous', () => {
    expect(files.length).toBeGreaterThan(10)
  })

  it.each(files)('%s declares permissions at the workflow level or on every job', file => {
    const text = readFileSync(join(dir, file), 'utf8')
    if (/^permissions:/m.test(text)) return
    expect(jobsWithoutPermissions(text)).toEqual([])
  })

  it('ADEV-438: pins every service and container image by digest', () => {
    // A tag like postgres:15 is whatever was pushed last, inside a job that may hold secrets.
    const unpinned: string[] = []
    for (const f of files) {
      for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
        const m = line.match(/^\s+image:\s+(\S+)/)
        if (m && !m[1].includes('${{') && !/@sha256:[0-9a-f]{64}$/.test(m[1])) unpinned.push(`${f}: ${m[1]}`)
      }
    }
    expect(unpinned).toEqual([])
  })

  it('pins the Vercel CLI to a version, never latest', () => {
    const offenders = files.filter(f => /vercel@latest/.test(readFileSync(join(dir, f), 'utf8')))
    expect(offenders).toEqual([])
  })

  it('installs production database dependencies without install scripts', () => {
    const text = readFileSync(join(dir, 'production-deployment.yml'), 'utf8')
    const job = text.slice(text.indexOf('database-migration:'), text.indexOf('deploy-production:'))
    expect(job).toContain('npm ci --ignore-scripts')
    expect(job).toContain('npm rebuild prisma @prisma/engines')
    expect(job).not.toMatch(/npm ci\s*$/m)
  })
})
