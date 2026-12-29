/**
 * Starts the fleet heartbeat (ADEV-570) and the landing watch (ADEV-1501) from the five-minute
 * waiting-settle cron (ADEV-676).
 *
 * GitHub throttles this repository's schedules: fleet-heartbeat.yml, merged 2026-12-07T00:02Z, ran
 * once in the next eleven hours, so a stalled worker could sit unnoticed far longer than the six
 * hours the alarm promises. Vercel's cron is not throttled, so it sends each workflow a
 * `repository_dispatch` through the same GitHub App the agent wake uses (lib/agent-wake.ts):
 * - `fleet-heartbeat` once an hour, in the five-minute window starting at DISPATCH_MINUTE;
 * - `landing-watch` every ten minutes, so stuck web deploys are noticed within twenty.
 * Each workflow's schedule stays as the fallback; its concurrency group keeps the two from
 * overlapping, and a duplicate run only re-reads (filing is idempotent).
 *
 * Off unless ASTRID_FLEET_HEARTBEAT_REPOSITORY names the repository (`owner/repo`). Carries no
 * payload. Throws on a failed dispatch; the cron logs it and the settle job is unaffected.
 */
import { getGitHubApp, githubAppConfigured } from '@/lib/github/app'
import { createLogger } from '@/lib/logger'

const log = createLogger('fleet-heartbeat-dispatch')

export const FLEET_HEARTBEAT_EVENT_TYPE = 'fleet-heartbeat'
export const LANDING_WATCH_EVENT_TYPE = 'landing-watch'
/** The hour's five-minute window the dispatch is sent in, matching the workflow's own `41 * * * *`. */
export const DISPATCH_MINUTE = 40
const REPOSITORY_PATTERN = /^[\w.-]+\/[\w.-]+$/

export type FleetHeartbeatDispatch = 'sent' | 'not-this-tick' | 'off'

/** Whether this cron tick is the hour's one dispatch tick. */
export function isDispatchTick(now: Date): boolean {
  const minute = now.getUTCMinutes()
  return minute >= DISPATCH_MINUTE && minute < DISPATCH_MINUTE + 5
}

/** Whether this cron tick starts the landing watch: every other five-minute tick. */
export function isLandingWatchTick(now: Date): boolean {
  return now.getUTCMinutes() % 10 < 5
}

async function dispatch(eventType: string, thisTick: boolean): Promise<FleetHeartbeatDispatch> {
  const repository = process.env.ASTRID_FLEET_HEARTBEAT_REPOSITORY?.trim()
  if (!repository || !REPOSITORY_PATTERN.test(repository) || !githubAppConfigured()) return 'off'
  if (!thisTick) return 'not-this-tick'
  const [owner, repo] = repository.split('/')
  const app = getGitHubApp()
  const { data: installation } = await app.octokit.request('GET /repos/{owner}/{repo}/installation', { owner, repo })
  const octokit = await app.getInstallationOctokit(installation.id)
  await octokit.request('POST /repos/{owner}/{repo}/dispatches', { owner, repo, event_type: eventType })
  log.info({ repository, eventType }, 'Workflow dispatched')
  return 'sent'
}

export const dispatchFleetHeartbeat = (now = new Date()) => dispatch(FLEET_HEARTBEAT_EVENT_TYPE, isDispatchTick(now))

export const dispatchLandingWatch = (now = new Date()) => dispatch(LANDING_WATCH_EVENT_TYPE, isLandingWatchTick(now))
