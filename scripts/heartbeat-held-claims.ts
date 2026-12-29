#!/usr/bin/env npx tsx
/**
 * Renew the claim leases this cloud run holds (ADEV-37).
 *
 *   npx tsx scripts/heartbeat-held-claims.ts --agent <mailbox> --list <boardId>
 *
 * agent-run.yml starts it while the agent works, with ASTRID_RUN_STARTED_AT set to
 * the run's start. It renews only leases taken or renewed since then
 * (scripts/lib/held-claims.ts). It never fails the run: every error is printed and
 * the next tick tries again. Started by that step, it stays up until the step's shell
 * loop ends, so a run logs in once (ADEV-1430). If it dies, that loop starts it again.
 *
 * Sidecar mode (ADEV-449) is the same tick on a timer, for a device loop or an interactive
 * session, which have no workflow step to run it:
 *
 *   npx tsx scripts/heartbeat-held-claims.ts --loop --agent claude --list <boardId> --until-pid <launcher pid>
 *
 * Start it BEFORE claiming: it renews only leases taken since it started (ASTRID_RUN_STARTED_AT,
 * which it sets to now when unset). It stops when --until-pid exits, so a dead run stops
 * renewing and its task returns to Ready within lease + one cron tick. --interval is seconds.
 *
 * ADEV-691: pass `--claims-file <path>` (default ASTRID_FIXALL_CLAIMS_FILE, which
 * claim-fixall-task.ts appends to) so it renews only this session's own claims, re-read each
 * tick. A --loop with no --until-pid stops after --max-hours (default 4).
 *
 * ADEV-1311: between ticks, the sidecar looks every 20 seconds for a new line in the claims file
 * and renews only the tasks where the server says a person's comment waits for the agent.
 */
import { existsSync, readFileSync } from 'node:fs'
import { loadScriptEnv } from './lib/load-env'
import { resolveAgentAuthorId } from './lib/agent-author'
import { scriptClient } from './lib/script-client'
import { DEFAULT_HEARTBEAT_INTERVAL_SECONDS, runHeartbeatLoop } from './lib/heartbeat-loop'
import { readOwnAgents } from './lib/own-agents'
import { workflowStepShellPid } from './lib/workflow-step-shell'
import { claimsToRenew, nothingToRenewLine, type HeldClaimTask } from './lib/held-claims'

loadScriptEnv()

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i === -1 ? undefined : process.argv[i + 1]
}

/** With a claims file, only this session's claims (ADEV-691); a missing file means none yet. */
function readOwnClaims(): string[] | undefined {
  const file = flag('--claims-file') ?? process.env.ASTRID_FIXALL_CLAIMS_FILE?.trim() ?? undefined
  if (!file) return undefined
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(line => line.trim()) : []
}

/** What the last tick left for the quick step: how to renew, and whose comment waits (ADEV-1311). */
let renew: ((id: string) => Promise<void>) | undefined
const awaited = new Set<string>()
let claimsSeen = 0
/** One login for a sidecar's life (ADEV-1425), not one per tick: the client renews its own token. */
let session: ReturnType<typeof scriptClient> | undefined

/**
 * Between ticks: a new claim of this session gets a tick now, and a task where a person's comment
 * waits is renewed, because their apps show the agent working only while it renews. No board read.
 */
async function quick(): Promise<boolean> {
  if ((readOwnClaims()?.length ?? 0) > claimsSeen) return true
  for (const id of [...awaited]) await renew?.(id)
  return false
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
  const client = (session ??= scriptClient({ clientId, clientSecret }))
  const accessToken = await client.accessToken()
  const agentId = await resolveAgentAuthorId({ mailbox, accessToken })
  if (!agentId) {
    console.error(`HEARTBEAT: could not resolve the ${mailbox} agent`)
    return
  }
  const ownAgentIds = (await readOwnAgents({ accessToken })).filter(agent => agent.kind === mailbox).map(agent => agent.id)
  // Read before the board, so a claim made in between is new to the next quick step.
  const ownClaims = readOwnClaims()
  // A failed board read throws (`HTTP <n> from /api/v1/tasks`) and main() prints it.
  const { tasks } = await client.getBoardTasks({ listId, limit: 500 })
  const board = tasks as HeldClaimTask[]
  // The worker id this run claimed under (ADEV-448); none, and claims carrying one are skipped.
  const workerId = flag('--worker') ?? process.env.ASTRID_WORKER_ID?.trim() ?? undefined
  const ids = claimsToRenew(board, { agentId, ownAgentIds, runStartedAt, now: new Date(), workerId, ownClaims })
  // One line when there is nothing to do, so a silent no-op shows in the log (ADEV-310).
  if (ids.length === 0) console.log(nothingToRenewLine(board, agentId, ownAgentIds))
  claimsSeen = ownClaims?.length ?? 0
  awaited.clear()
  renew = async id => {
    const result = await client.heartbeatTask(id, { agentMailbox: mailbox, ...(workerId ? { workerId } : {}) })
    if (result.outcome === 'renewed' && result.renewSeconds) awaited.add(id)
    else awaited.delete(id)
    console.log(`HEARTBEAT: ${id} → HTTP ${result.status}`)
  }
  for (const id of ids) await renew(id)
}

async function main(): Promise<void> {
  const pidFlag = flag('--until-pid')
  const asked = process.argv.includes('--loop') || pidFlag !== undefined
  const stepShell = asked ? undefined : workflowStepShellPid(process.pid)
  const loop = asked || stepShell !== undefined
  const startedRaw = process.env.ASTRID_RUN_STARTED_AT
  // A sidecar started by hand has no run start but its own.
  const runStartedAt = startedRaw ? new Date(startedRaw) : loop ? new Date() : new Date(NaN)
  if (!loop) return tick(runStartedAt)
  const untilPid = pidFlag === undefined ? stepShell : Number(pidFlag)
  const interval = Number(flag('--interval') ?? DEFAULT_HEARTBEAT_INTERVAL_SECONDS)
  const maxHoursFlag = flag('--max-hours')
  // ADEV-691: nothing to watch means nothing ends it, so bound it.
  const maxHours = maxHoursFlag !== undefined ? Number(maxHoursFlag) : untilPid === undefined ? 4 : undefined
  if ((untilPid !== undefined && !Number.isInteger(untilPid)) || !(interval > 0) ||
      (maxHours !== undefined && !(maxHours > 0))) {
    console.error('HEARTBEAT: --until-pid must be a pid, and --interval and --max-hours positive numbers')
    return
  }
  if (stepShell !== undefined) console.log(`HEARTBEAT: staying up until the step's shell loop (pid ${stepShell}) ends`)
  if (untilPid === undefined) console.log(`HEARTBEAT: no --until-pid, so this sidecar stops after ${maxHours}h`)
  await runHeartbeatLoop({
    // A failed tick logs in afresh next time, in case the token itself was refused.
    tick: () => tick(runStartedAt).catch(error => { session = undefined; throw error }), quick, intervalSeconds: interval, untilPid,
    ...(maxHours !== undefined ? { maxSeconds: maxHours * 3600 } : {}),
  })
}

main().catch(error => console.error(`HEARTBEAT: ${(error as Error).message}`))
