/**
 * `astrid-agent run`: claim one task, start the harness on it, keep the claim
 * lease alive while it works, and give the task back if the harness fails.
 * The steps every unattended agent repeats (AWTD-1696), in one place.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync } from 'node:fs'

import type { AstridClient } from './client.js'
import { startCopilotSession } from './copilot-session.js'
import type { AstridTask } from './types.js'
import { deriveWorkerIdentity, workerIdentityFields } from './worker-identity.js'

export type Harness = 'claude' | 'codex' | 'copilot' | 'custom'

export const HARNESSES: readonly Harness[] = ['claude', 'codex', 'copilot', 'custom']

/** What `run` resolves to; the CLI maps it onto an exit code. */
export type RunOutcome =
  | { kind: 'idle' }
  | { kind: 'done'; taskId: string }
  | { kind: 'failed'; taskId: string; reason: string }
  | { kind: 'lost'; taskId: string }

export interface RunOptions {
  agent: string
  listId?: string
  harness: Harness
  /** A shell command for `custom`; it reads the task from the ASTRID_TASK_* variables. */
  command?: string
  /** Work this task instead of the head of the queue. */
  taskId?: string
  includeUnassigned?: boolean
  leaseSeconds?: number
  /** Worker id sent on claim and heartbeat (ADEV-448). */
  workerId?: string
  /** How often to renew the lease, unless the server asks for sooner. Defaults to a third of the lease. */
  heartbeatMs?: number
  /**
   * Claim through `claim-fixall` (ADEV-86): the route client credentials can use, as
   * Astrid's own cloud worker holds. Such a claim carries no lease, so no heartbeat is
   * sent; the claim is recorded in `ASTRID_FIXALL_CLAIMS_FILE`, and a failed task is left
   * to the worker's own release step rather than released here.
   */
  fixall?: boolean
  /**
   * Read the board's orchestration policy (needs `listId`) and stand down when its routing
   * names other agents. Fails open: a policy that cannot be read never stops the worker.
   */
  policy?: boolean
}

/** Whether routing admits `agent`. No list of agents admits anyone. */
export function routingAdmits(agents: string[] | null | undefined, agent: string): boolean {
  if (!agents || agents.length === 0) return true
  const wanted = new Set([agent, `ai-agent-${agent}`])
  return agents.some(name => wanted.has(name))
}

export interface HarnessProcess {
  /** Resolves to the exit code; null when killed by a signal. */
  exited: Promise<number | null>
  kill: () => void
  /** Why it failed, in its own words (the Copilot SDK session's error text). */
  failure?: () => string | undefined
  /** When it last did anything. A heartbeat is sent only while this is within the lease. */
  lastActivityAt?: () => number
}

export interface RunDeps {
  client: AstridClient
  env: Record<string, string | undefined>
  log: (line: string) => void
  start?: (argv: string[], env: Record<string, string | undefined>, shell: boolean) => HarnessProcess
  /**
   * Start the Copilot SDK session (ADEV-237). Rejecting means the SDK cannot run here, and
   * the `copilot -p` spawn takes over. Defaults to the real SDK, unless `start` is injected
   * (a test's fake spawn), in which case there is no session.
   */
  startCopilot?: (prompt: string, env: Record<string, string | undefined>) => Promise<HarnessProcess>
}

const DEFAULT_LEASE_SECONDS = 900

/** The queue response's per-list guidance (`listInstructions`, `projectGoals`). */
export interface GuidanceEntry { listId: string; instructions: string }
export interface QueueGuidance { listInstructions?: GuidanceEntry[]; projectGoals?: GuidanceEntry[] }

/** The prompt every harness gets: the task, and who is reporting on it. */
export function buildPrompt(task: AstridTask, agent: string, guidance: QueueGuidance = {}): string {
  const name = task.identifier ? `${task.identifier}: ${task.title}` : task.title
  const listId = task.listId ?? task.listIds?.[0]
  const forList = (entries?: GuidanceEntry[]) => entries?.find(entry => entry.listId === listId)?.instructions
  // Each entry is already wrapped as untrusted guidance by the server.
  const sections = [forList(guidance.listInstructions), forList(guidance.projectGoals)].filter(Boolean)
  return [
    ...sections.map(section => `${section}\n`),
    `Work this Astrid task and report on it as the "${agent}" agent: ${name}`,
    task.description ? `\n${task.description}` : '',
    `\nTask id: ${task.id}`,
  ].join('\n')
}

/** The argv for a built-in harness. `custom` has no argv: it is a shell command. */
export function harnessArgv(harness: Exclude<Harness, 'custom'>, prompt: string): string[] {
  switch (harness) {
    case 'claude': return ['claude', '-p', prompt]
    case 'codex': return ['codex', 'exec', prompt]
    case 'copilot': return ['copilot', '-p', prompt]
  }
}

function defaultStart(argv: string[], env: Record<string, string | undefined>, shell: boolean): HarnessProcess {
  const child: ChildProcess = shell
    ? spawn(argv[0], { env: env as NodeJS.ProcessEnv, shell: true, stdio: 'inherit' })
    : spawn(argv[0], argv.slice(1), { env: env as NodeJS.ProcessEnv, stdio: 'inherit' })
  const exited = new Promise<number | null>(resolve => {
    child.on('error', () => resolve(127))
    child.on('close', code => resolve(code))
  })
  return { exited, kill: () => { child.kill('SIGTERM') } }
}

export async function runAgent(options: RunOptions, deps: RunDeps): Promise<RunOutcome> {
  const { client, log } = deps
  if (options.harness === 'custom' && !options.command) throw new Error('--harness custom needs --command')

  if (options.policy && options.listId) {
    try {
      const { effective } = await client.getListPolicy(options.listId)
      if (!routingAdmits(effective?.routing?.agents, options.agent)) {
        log(`POLICY: routing on ${options.listId} does not admit ${options.agent}`)
        return { kind: 'idle' }
      }
    } catch (error) {
      log(`POLICY: unreadable, running without it (${error instanceof Error ? error.message : String(error)})`)
    }
  }

  const queue = options.taskId
    ? undefined
    : await client.getQueue({
        agent: options.agent,
        listId: options.listId,
        includeUnassigned: options.includeUnassigned,
      })
  const candidates = options.taskId
    ? [options.taskId]
    : ((queue?.queue as Array<{ id: string }> | undefined) ?? []).map(task => task.id)
  const guidance: QueueGuidance = {
    listInstructions: queue?.listInstructions as GuidanceEntry[] | undefined,
    projectGoals: queue?.projectGoals as GuidanceEntry[] | undefined,
  }

  let claimed: string | null = null
  /** How soon the server wants the next heartbeat: set while a comment waits (ADEV-1311). */
  let renewSeconds: number | undefined
  for (const id of candidates) {
    if (options.fixall) {
      const origin = workerIdentityFields(deriveWorkerIdentity(deps.env))
      const result = await client.claimFixallTask(id, { action: 'ready', agent: options.agent, listId: options.listId, ...origin })
      if (result.claimed) { claimed = id; break }
      log(`CLAIM_CONFLICT ${id}: ${result.error ?? 'taken'}`)
      continue
    }
    const result = await client.claimTask(id, {
      action: 'claim',
      agentMailbox: options.agent,
      ...(options.leaseSeconds ? { leaseSeconds: options.leaseSeconds } : {}),
      ...(options.workerId ? { workerId: options.workerId } : {}),
    })
    if (result.outcome === 'claimed') { claimed = id; renewSeconds = result.renewSeconds; break }
    // A lost race is ordinary: try the next task. Anything else is not.
    if (result.outcome === 'conflict' || result.outcome === 'already_yours' || result.outcome === 'not_ready') {
      log(`CLAIM_CONFLICT ${id}: ${result.outcome}`)
      continue
    }
    throw new Error(`claim ${id}: ${result.outcome} (HTTP ${result.status})`)
  }
  if (!claimed) return { kind: 'idle' }
  const taskId = claimed
  log(`CLAIMED ${taskId}`)
  // The worker's release step reads this file to give back what a dead run claimed.
  const claimsFile = deps.env.ASTRID_FIXALL_CLAIMS_FILE
  if (options.fixall && claimsFile) appendFileSync(claimsFile, `${taskId}\n`)

  const task = await client.getTask(taskId)
  const prompt = buildPrompt(task, options.agent, guidance)
  const env = {
    ...deps.env,
    ASTRID_TASK_ID: task.id,
    ASTRID_TASK_IDENTIFIER: task.identifier ?? '',
    ASTRID_TASK_TITLE: task.title,
    ASTRID_TASK_PROMPT: prompt,
    ASTRID_AGENT: options.agent,
  }
  const start = deps.start ?? defaultStart
  let proc: HarnessProcess | undefined
  if (options.harness === 'copilot') {
    const startCopilot = deps.startCopilot ?? (deps.start ? undefined : (text: string, vars: Record<string, string | undefined>) => startCopilotSession(text, vars, { log }))
    if (startCopilot) {
      try {
        proc = await startCopilot(prompt, env)
      } catch (error) {
        log(`COPILOT_SDK: could not start (${error instanceof Error ? error.message : String(error)}); falling back to copilot -p`)
      }
    }
  }
  proc ??= options.harness === 'custom'
    ? start([options.command as string], env, true)
    : start(harnessArgv(options.harness, prompt), env, false)
  const running = proc

  let lost = false
  const leaseSeconds = options.leaseSeconds ?? DEFAULT_LEASE_SECONDS
  const slowMs = options.heartbeatMs ?? Math.floor((leaseSeconds * 1000) / 3)
  let timer: ReturnType<typeof setInterval> | undefined
  let paceMs = 0
  let ended = false
  const pace = () => {
    const wanted = renewSeconds ? Math.min(slowMs, renewSeconds * 1000) : slowMs
    if (ended || wanted === paceMs) return
    clearInterval(timer)
    paceMs = wanted
    timer = setInterval(beat, wanted)
  }
  const beat = () => {
    // A session that has done nothing for a whole lease is hung: let the lease expire.
    if (running.lastActivityAt && Date.now() - running.lastActivityAt() > leaseSeconds * 1000) {
      log(`HEARTBEAT_SKIPPED ${taskId}: no ${options.harness} activity within the lease`)
      return
    }
    client.heartbeatTask(taskId, {
      agentMailbox: options.agent,
      ...(options.leaseSeconds ? { leaseSeconds } : {}),
      ...(options.workerId ? { workerId: options.workerId } : {}),
    })
      .then(result => {
        if (result.outcome === 'renewed') {
          renewSeconds = result.renewSeconds
          pace()
          return
        }
        // The claim is gone: another worker may hold the task, so stop working for it.
        lost = true
        log(`HEARTBEAT_LOST ${taskId}: ${result.outcome}`)
        running.kill()
      })
      // A failed heartbeat is not a lost claim; the next tick tries again.
      .catch(error => log(`HEARTBEAT ${taskId}: ${error instanceof Error ? error.message : String(error)}`))
  }
  // A fixall claim has no lease to renew; a heartbeat would answer "not yours" and stop the harness.
  if (!options.fixall) pace()

  let code: number | null
  try {
    code = await running.exited
  } finally {
    ended = true
    clearInterval(timer)
  }

  if (lost) return { kind: 'lost', taskId }
  if (code === 0) return { kind: 'done', taskId }

  const reason = running.failure?.() ?? `the ${options.harness} harness exited ${code === null ? 'on a signal' : `with code ${code}`}`
  if (options.fixall) {
    // The worker's release step gives it back, with the branch it left (ASTRID_FIXALL_CLAIMS_FILE).
    await client.addComment(taskId, `Agent run failed: ${reason}. The worker's release step returns the task.`).catch(() => undefined)
    return { kind: 'failed', taskId, reason }
  }
  // Say why, then give the task back so the next run can take it.
  await client.addComment(taskId, `Agent run failed: ${reason}. Releasing the claim.`).catch(() => undefined)
  await client.releaseTask(taskId, options.agent).catch(() => undefined)
  return { kind: 'failed', taskId, reason }
}
