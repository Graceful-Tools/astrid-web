/**
 * ADEV-371: four secrets sat at repo level on a public repo, readable by any workflow on
 * any branch. Every job that names one must declare the environment that will hold it, so
 * Jon can move the value there (a job in an environment still sees repo-level secrets, so
 * declaring first breaks nothing). The environment holds the branch policy.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const yaml = require('js-yaml')

const WORKFLOWS = '.github/workflows'

const SECRET_ENVIRONMENT: Record<string, string> = {
  ASTRID_CI_CLIENT_SECRET: 'agent|preview',
  // ADEV-552: the security review reads it from `review`, which holds nothing else, so `agent` can admit only main.
  CLAUDE_CODE_OAUTH_TOKEN: 'agent|review',
  // ADEV-552: the app that can merge (and, as the workflow lander, merge workflow files) is minted only
  // in `release` (main only); coding jobs mint the Coder app, which has no Workflows permission.
  AGENT_APP_PRIVATE_KEY: 'release',
  CODER_APP_PRIVATE_KEY: 'agent',
  VERCEL_TOKEN_PREVIEW: 'preview',
  VERCEL_AUTOMATION_BYPASS_SECRET: 'preview',
}

type Job = { environment?: string | { name?: string } }

function environmentOf(job: Job): string | undefined {
  return typeof job.environment === 'string' ? job.environment : job.environment?.name
}

describe('repo-level secrets are read only through an environment (ADEV-371)', () => {
  it('every job naming one declares an environment that may hold it', () => {
    const offenders: string[] = []
    for (const file of readdirSync(WORKFLOWS).filter(f => /\.ya?ml$/.test(f))) {
      const doc = yaml.load(readFileSync(join(WORKFLOWS, file), 'utf8')) as { jobs?: Record<string, Job> }
      for (const [id, job] of Object.entries(doc.jobs ?? {})) {
        const text = JSON.stringify(job)
        for (const [secret, allowed] of Object.entries(SECRET_ENVIRONMENT)) {
          if (!new RegExp(`secrets\\.${secret}(?![A-Za-z0-9_])`).test(text)) continue
          const env = environmentOf(job)
          if (!env || !new RegExp(`^(${allowed})$`).test(env)) offenders.push(`${file}:${id} reads ${secret} (environment: ${env ?? 'none'})`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('no workflow reads a long-lived ASTRID_MCP_TOKEN bearer: jobs mint a short-lived token from the CI client', () => {
    const readers = readdirSync(WORKFLOWS)
      .filter(f => /\.ya?ml$/.test(f))
      .filter(f => /secrets\.ASTRID_MCP_TOKEN(?![A-Za-z0-9_])/.test(readFileSync(join(WORKFLOWS, f), 'utf8')))
    expect(readers).toEqual([])
  })
})
