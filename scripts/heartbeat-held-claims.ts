#!/usr/bin/env npx tsx
/**
 * Renew the claim leases this cloud run holds (ADEV-37).
 *
 *   npx tsx scripts/heartbeat-held-claims.ts --agent <mailbox> --list <boardId>
 *
 * agent-run.yml runs it every 5 minutes while the agent works, with
 * ASTRID_RUN_STARTED_AT set to the run's start. It renews only leases taken or
 * renewed since then (scripts/lib/held-claims.ts). It never fails the run:
 * every error is printed and the next tick tries again.
 *
 * Sidecar mode (ADEV-449) is the same tick on a timer, for a device loop or an interactive
 * session, which have no workflow step to run it:
 *
 *   npx tsx scripts/heartbeat-held-claims.ts --loop --agent claude --list <boardId> --until-pid <launcher pid>
 *
 * Start it BEFORE claiming: it renews only leases taken since it started (ASTRID_RUN_STARTED_AT,
 * which it sets to now when unset). It stops when --until-pid exits, so a dead run stops
 * renewing and its task returns to Ready within lease + one cron tick. --interval is seconds.
 */
import { loadScriptEnv } from './lib/load-env'
import { resolveAgentAuthorId } from './lib/agent-author'
import { scriptClient } from './lib/script-client'
import { DEFAULT_HEARTBEAT_INTERVAL_SECONDS, runHeartbeatLoop } from './lib/heartbeat-loop'
import { claimsToRenew, nothingToRenewLine, type HeldClaimTask } from './lib/held-claims'

loadScriptEnv()

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i === -1 ? undefined : process.argv[i + 1]
}

async function tick(runStartedAt: Date): Promise<void> {
  const mailbox = flag('--agent')
  const listId = flag('--list')
  if (!mailbox || !listId || Number.isNaN(runStartedAt.getTime())) {
    console.error('HEARTBEAT: needs --agent, --list and ASTRID_RUN_STARTED_AT')
    return
  }
  const clientId = process.env.ASTRID_OAUTH_CLIENT_ID
  const clientSecret = process.env.ASTRID_OAUTH_CLIENT_SECRET
  if (!clientId || !clientSecret) {
    console.error('HEARTBEAT: no OAuth client in the environment')
    return
  }
  const client = scriptClient({ clientId, clientSecret })
  const agentId = await resolveAgentAuthorId({ mailbox, accessToken: await client.accessToken() })
  if (!agentId) {
    console.error(`HEARTBEAT: could not resolve the ${mailbox} agent`)
    return
  }
  // A failed board read throws (`HTTP <n> from /api/v1/tasks`) and main() prints it.
  const { tasks } = await client.getBoardTasks({ listId, limit: 500 })
  const board = tasks as HeldClaimTask[]
  // The worker id this run claimed under (ADEV-448); none, and claims carrying one are skipped.
  const workerId = flag('--worker') ?? process.env.ASTRID_WORKER_ID?.trim() ?? undefined
  const ids = claimsToRenew(board, { agentId, runStartedAt, now: new Date(), workerId })
  // One line when there is nothing to do, so a silent no-op shows in the log (ADEV-310).
  if (ids.length === 0) console.log(nothingToRenewLine(board, agentId))
  for (const id of ids) {
    const result = await client.heartbeatTask(id, { agentMailbox: mailbox, ...(workerId ? { workerId } : {}) })
    console.log(`HEARTBEAT: ${id} → HTTP ${result.status}`)
  }
}

async function main(): Promise<void> {
  const loop = process.argv.includes('--loop') || flag('--until-pid') !== undefined
  const startedRaw = process.env.ASTRID_RUN_STARTED_AT
  // A sidecar started by hand has no run start but its own.
  const runStartedAt = startedRaw ? new Date(startedRaw) : loop ? new Date() : new Date(NaN)
  if (!loop) return tick(runStartedAt)
  const pidFlag = flag('--until-pid')
  const untilPid = pidFlag === undefined ? undefined : Number(pidFlag)
  const interval = Number(flag('--interval') ?? DEFAULT_HEARTBEAT_INTERVAL_SECONDS)
  if ((untilPid !== undefined && !Number.isInteger(untilPid)) || !(interval > 0)) {
    console.error('HEARTBEAT: --until-pid must be a pid and --interval a positive number of seconds')
    return
  }
  await runHeartbeatLoop({ tick: () => tick(runStartedAt), intervalSeconds: interval, untilPid })
}

main().catch(error => console.error(`HEARTBEAT: ${(error as Error).message}`))
