#!/usr/bin/env tsx
/**
 * Print the failed-step logs of a CI run (ADEV-338), and name any job GitHub cancelled, such as one
 * past its time limit (ADEV-1712). Read-only: it only runs `gh run list`, `gh run view`,
 * `gh pr view` and a `gh api` GET, with the agent's own GH_TOKEN (it reads Actions since ADEV-340). Rules and the reason: scripts/lib/ci-logs.ts.
 *
 * Usage (npm run ci:logs -- ...):
 *   --run <id>        the failed-step log of that run
 *   --branch <name>   the newest runs on the branch; the failed-step log of the newest red one
 *   --pr <number>     the same, for the PR's head branch
 *   --tail <lines>    keep the last N lines of the log (default 200)
 *   --repo <o/name>   another app repo, e.g. Graceful-Tools/astrid-core (default: this checkout)
 */
import { execFileSync } from 'node:child_process'
import {
  annotationArgs,
  ciLogsEnv,
  describeStoppedJobs,
  failedLogArgs,
  parseCiLogsArgs,
  pickRedRun,
  prBranchArgs,
  runJobsArgs,
  runListArgs,
  tailLines,
  type CiJob,
} from './lib/ci-logs'

interface RunRow {
  databaseId: number
  workflowName: string
  status: string
  conclusion: string | null
  headSha: string
  url: string
}

function main() {
  const { target, tail, repo } = parseCiLogsArgs(process.argv.slice(2))
  const env = ciLogsEnv(process.env) as NodeJS.ProcessEnv
  const gh = (args: string[]) =>
    execFileSync('gh', args, { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120_000 })

  let runId: string
  if (target.kind === 'run') {
    runId = target.runId
  } else {
    const branch = target.kind === 'pr' ? gh(prBranchArgs(target.number, repo)).trim() : target.branch
    const runs = JSON.parse(gh(runListArgs(branch, repo))) as RunRow[]
    for (const run of runs) {
      console.log(`${run.databaseId}  ${run.workflowName}  ${run.status}/${run.conclusion ?? '-'}  ${run.headSha.slice(0, 7)}  ${run.url}`)
    }
    const red = pickRedRun(runs)
    if (!red) {
      console.log(`CI: no failed or cancelled run among the newest ${runs.length} on ${branch}`)
      return
    }
    runId = String(red.databaseId)
    console.log(`\nCI: failed-step log of run ${runId}\n`)
  }
  const { jobs } = JSON.parse(gh(runJobsArgs(runId, repo))) as { jobs: CiJob[] }
  const stopped = describeStoppedJobs(jobs, jobId =>
    (JSON.parse(gh(annotationArgs(jobId, repo))) as { annotation_level: string; message: string }[])
      .filter(a => a.annotation_level === 'failure')
      .map(a => a.message))
  for (const line of stopped) console.log(line)
  console.log(tailLines(gh(failedLogArgs(runId, repo)), tail))
}

try {
  main()
} catch (error) {
  console.error(`ci-logs failed: ${error instanceof Error ? error.message.split('\n')[0] : error}`)
  process.exit(1)
}
