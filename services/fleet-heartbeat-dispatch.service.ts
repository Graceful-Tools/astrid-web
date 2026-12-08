/**
 * Starts the fleet heartbeat (ADEV-570) from the five-minute waiting-settle cron (ADEV-676).
 *
 * fleet-heartbeat.yml's own hourly schedule is throttled by GitHub for this repository: merged
 * 2026-12-07T00:02Z, it ran once in the next eleven hours, so a stalled worker could sit unnoticed
 * far longer than the six hours the alarm promises. Vercel's cron is not throttled, so it sends the
 * workflow a `repository_dispatch` (type `fleet-heartbeat`) once an hour, in the five-minute window
 * starting at DISPATCH_MINUTE, through the same GitHub App the agent wake uses (lib/agent-wake.ts).
 * The workflow's schedule stays as the fallback; its concurrency group keeps the two from
 * overlapping, and a duplicate run only re-reads the boards (filing is idempotent).
 *
 * Off unless ASTRID_FLEET_HEARTBEAT_REPOSITORY names the repository (`owner/repo`). Carries no
 * payload. Throws on a failed dispatch; the cron logs it and the settle job is unaffected.
 */
import { getGitHubApp, githubAppConfigured } from '@/lib/github/app'
import { createLogger } from '@/lib/logger'

const log = createLogger('fleet-heartbeat-dispatch')

export const FLEET_HEARTBEAT_EVENT_TYPE = 'fleet-heartbeat'
/** The hour's five-minute window the dispatch is sent in, matching the workflow's own `41 * * * *`. */
export const DISPATCH_MINUTE = 40
const REPOSITORY_PATTERN = /^[\w.-]+\/[\w.-]+$/

export type FleetHeartbeatDispatch = 'sent' | 'not-this-tick' | 'off'

/** Whether this cron tick is the hour's one dispatch tick. */
export function isDispatchTick(now: Date): boolean {
  const minute = now.getUTCMinutes()
  return minute >= DISPATCH_MINUTE && minute < DISPATCH_MINUTE + 5
}

export async function dispatchFleetHeartbeat(now = new Date()): Promise<FleetHeartbeatDispatch> {
  const repository = process.env.ASTRID_FLEET_HEARTBEAT_REPOSITORY?.trim()
  if (!repository || !REPOSITORY_PATTERN.test(repository) || !githubAppConfigured()) return 'off'
  if (!isDispatchTick(now)) return 'not-this-tick'
  const [owner, repo] = repository.split('/')
  const app = getGitHubApp()
  const { data: installation } = await app.octokit.request('GET /repos/{owner}/{repo}/installation', { owner, repo })
  const octokit = await app.getInstallationOctokit(installation.id)
  await octokit.request('POST /repos/{owner}/{repo}/dispatches', { owner, repo, event_type: FLEET_HEARTBEAT_EVENT_TYPE })
  log.info({ repository }, 'Fleet heartbeat dispatched')
  return 'sent'
}
