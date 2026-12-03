#!/usr/bin/env tsx
/**
 * Measure merge-from-main churn on merged agent PRs (ADEV-545). Read-only: `gh pr list`,
 * `gh pr view` and `gh run list`. For each of the last N merged agent PRs it counts the
 * "Merge remote-tracking branch" / "Merge branch 'main'" commits on the branch and the CI runs
 * (workflow runs on the branch) that were started by pushes after the first one.
 *
 * Usage: npx tsx scripts/measure-merge-churn.ts [--limit 30] [--json]
 */
import { execFileSync } from 'node:child_process'

interface PrRow {
  number: number
  headRefName: string
}

interface CommitRow {
  messageHeadline: string
}

export const isMainMerge = (headline: string): boolean =>
  /^Merge (remote-tracking )?branch '(origin\/)?main'/.test(headline)

const gh = (args: string[]): string => execFileSync('gh', args, { encoding: 'utf8' })

const args = process.argv.slice(2)
const limitIdx = args.indexOf('--limit')
const limit = limitIdx >= 0 ? Number(args[limitIdx + 1]) : 30
const asJson = args.includes('--json')

function main() {
  const prs = (JSON.parse(
    gh(['pr', 'list', '--state', 'merged', '--limit', '200', '--json', 'number,headRefName'])
  ) as PrRow[])
    .filter((p) => p.headRefName.startsWith('agent/'))
    .slice(0, limit)

  const rows = prs.map((pr) => {
    const { commits } = JSON.parse(
      gh(['pr', 'view', String(pr.number), '--json', 'commits'])
    ) as { commits: CommitRow[] }
    const mergeCommits = commits.filter((c) => isMainMerge(c.messageHeadline)).length
    const runs = JSON.parse(
      gh([
        'run', 'list', '--branch', pr.headRefName, '--limit', '100',
        '--json', 'databaseId,event',
      ])
    ) as { databaseId: number; event: string }[]
    return {
      pr: pr.number,
      branch: pr.headRefName,
      commits: commits.length,
      mergeCommits,
      ciRuns: runs.filter((r) => r.event === 'pull_request' || r.event === 'push').length,
    }
  })

  const total = (k: 'commits' | 'mergeCommits' | 'ciRuns') => rows.reduce((n, r) => n + r[k], 0)
  const summary = {
    prs: rows.length,
    commits: total('commits'),
    mergeCommits: total('mergeCommits'),
    prsWithMerge: rows.filter((r) => r.mergeCommits > 0).length,
    ciRuns: total('ciRuns'),
    ciRunsOnPrsWithMerge: rows.filter((r) => r.mergeCommits > 0).reduce((n, r) => n + r.ciRuns, 0),
  }

  if (asJson) {
    console.log(JSON.stringify({ summary, rows }, null, 2))
    return
  }
  for (const r of rows) {
    console.log(`#${r.pr}\tmerges=${r.mergeCommits}\tcommits=${r.commits}\tciRuns=${r.ciRuns}\t${r.branch}`)
  }
  console.log(JSON.stringify(summary))
}

if (process.argv[1]?.endsWith('measure-merge-churn.ts')) main()
