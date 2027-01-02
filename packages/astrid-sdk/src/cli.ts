/**
 * `astrid-agent`: the runner command a scheduler or a GitHub Actions job calls.
 * Its exit codes are the interface:
 *
 *   queue    0 there is work, start a run
 *            3 nothing to do, skip this tick
 *            1 could not tell (network, auth); never treat this as idle
 *   claim    0 claimed, start the task
 *   heartbeat 0 lease renewed, keep working
 *   release  0 released
 *            2 someone else has it, or it is no longer eligible; move on
 *            1 error
 *   handoff  0 the next agent has it, or a person when agents passed it on too often
 *            2 not this agent's to hand over; 1 refused or error
 *
 * These match astrid-web's scripts/agent-queue-status.ts and
 * scripts/claim-fixall-task.ts, which this command is meant to replace.
 *
 * Credentials come from the environment and are never printed:
 *   ASTRID_TOKEN                               an agent-bound token (preferred)
 *   ASTRID_CLIENT_ID + ASTRID_CLIENT_SECRET    client credentials
 *     (ASTRID_OAUTH_CLIENT_ID / ASTRID_OAUTH_CLIENT_SECRET are accepted too)
 *   ASTRID_API_URL                             the server origin
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { chatCommand, type ChatCommandArgs, type ChatCommandIO } from './chat-command.js'
import { AstridApiError, AstridClient, type AstridAuth } from './client.js'
import { couldNotTell, loopQueue, markSeen, type LoopArgs } from './queue-loop.js'
import { HARNESSES, runAgent, type Harness, type RunDeps } from './run.js'
import { decideQueueVerdict } from './verdict.js'
import { deriveWorkerIdentity, workerIdentityFields } from './worker-identity.js'

export const EXIT = {
  /** Work to do / the write succeeded. */
  WORK: 0,
  ERROR: 1,
  /** Claim or release refused: another worker has it, or it is not eligible. */
  CONFLICT: 2,
  /** The queue is idle. */
  IDLE: 3,
} as const

export interface CliIO extends ChatCommandIO {
  fetch?: typeof fetch
  /** Starts the harness process; injected by tests. */
  start?: RunDeps['start']
}

export const USAGE = `Usage: astrid-agent <command> [options]

Commands:
  queue    --agent <mailbox> [--list <listId>] [--include-unassigned]
           [--seen <file> [--write-seen]] [--require-polling]
           Print the queue verdict as JSON. Exit 0 work, 3 idle, 1 could not tell.
           --require-polling exits 1 unless the agent is in polling mode.
  queue    --lines --agent <mailbox> (--list <listId> | --board web|ios|windows|android) [--include-unassigned]
           [--spill-list <listId> ...] [--spill-board <name> ...] [--capabilities <a,b,c>]
           [--seen <file>] [--no-write-seen] [--long-run-window <h-h|always> --default-minutes <n> --max-tasks <n>]
           [--output <file>] [--json] [--dry-run] [--require-polling]
           The scheduled loop's preflight: QUEUE:/KEYS:/RUN-* lines on stdout, seen-file in the OS cache dir.
  queue    --lines --mark-seen --list <listId> (--seen-keys <json> | --seen-keys-file <path>) [--failed]
           Phase two of waking: record the keys a run was woken for (--failed gives each a strike).
  claim    <taskId> [--agent <mailbox>] [--resume] [--lease-seconds <n>] [--worker <id>]
           Atomic claim (POST /api/v1/tasks/:id/claim). Exit 0 claimed, 2 taken, 1 error.
           The claim holds a lease (15 min by default): heartbeat while you work.
  heartbeat <taskId> [--agent <mailbox>] [--lease-seconds <n>] [--worker <id>]
           Renew the claim lease. Exit 0 renewed, 2 the claim is gone (stop), 1 error.
  claim    <taskId> --fixall [--agent <mailbox>] [--list <listId>]
           Claim through /claim-fixall (Astrid's allowlisted boards).
  claim    <taskId> --fixall --resume --watermark <commentId>
           [--resume-context <json> | --resume-context-file <path>] [--agent <mailbox>] [--list <listId>]
           Answer a human reply to your own handback.
  release  <taskId> [--agent <mailbox>] [--comment <text>]
           Give a Doing claim back to Ready. Exit 0 released, 2 not yours, 1 error.
  handoff  <taskId> --to <agent> --finished <text> --next <text> [--agent <mailbox>] [--worker <id>]
           Hand a task you hold to another agent on its list, if that agent's owner allows it.
           Exit 0 handed over (NEEDS_PERSON: agents passed it on too often, so a person has it),
           2 not yours, 1 refused or error.

  run      --agent <mailbox> [--list <listId>] [--task <taskId>] [--include-unassigned]
           [--harness claude|codex|copilot|custom] [--command <shell command>] [--lease-seconds <n>] [--fixall] [--policy]
           Claim a task, start the harness on it, heartbeat while it runs, and
           release the claim if it fails. --policy stands down when the board's
           orchestration routing does not admit the agent. Exit 0 done, 3 nothing to claim,
           1 harness failed or error, 2 the claim was lost mid-run.
  status   --agent <mailbox> [--list <listId>] [--include-unassigned]
           Print the queue and the agent's mode as JSON. Exit 1 if it cannot tell.
  chat     [--install | --status | --uninstall] [--harness claude|copilot|codex] [--model <name>]
           [--folder <path> [--allow-commands]] [--claude-token | --no-claude-token]
           Answer your Astrid Messages with the agent on this computer, when
           "I run it" is chosen for Messages. Asks for the key the first time.
           --install starts it now and at every sign-in (Mac, Windows); --status and
           --uninstall check and stop that. --harness picks the agent: claude (Claude Code,
           unless set), copilot (GitHub Copilot) or codex (Codex). --model picks its model
           (opus for claude, auto for the others). --install keeps both. The agent gets Astrid's
           tools only. With claude, --folder lets it read and change files there, and
           --allow-commands lets it run commands, which can reach beyond the folder.
           --install --claude-token asks for a token from "claude setup-token", which lasts a
           year, and uses it instead of Claude Code's own login; --no-claude-token stops that.

Options:
  --origin <url>   Server origin (default: ASTRID_API_URL, then production)
  -h, --help       Show this help
  -v, --version    Show the version

Environment:
  ASTRID_TOKEN, or ASTRID_CLIENT_ID and ASTRID_CLIENT_SECRET`

const VALUED = new Set([
  '--agent', '--list', '--seen', '--origin', '--comment', '--lease-seconds', '--worker',
  '--watermark', '--resume-context', '--resume-context-file', '--harness', '--command', '--task',
  '--board', '--seen-keys', '--seen-keys-file', '--long-run-window', '--default-minutes', '--max-tasks', '--output',
  '--spill-list', '--spill-board', '--capabilities', '--folder', '--model',
  '--to', '--finished', '--next',
])
const BOOLEAN = new Set([
  '--include-unassigned', '--write-seen', '--require-polling', '--resume', '--fixall', '--policy', '--help', '-h', '--version', '-v',
  '--lines', '--no-write-seen', '--mark-seen', '--failed', '--dry-run', '--json',
  '--install', '--status', '--uninstall', '--allow-commands', '--claude-token', '--no-claude-token',
])

interface Parsed {
  positional: string[]
  flags: Map<string, string>
  switches: Set<string>
}

/** One left-to-right pass, so a flag's value is never read as a positional (AWTD-922). */
function parse(argv: string[]): Parsed {
  const positional: string[] = []
  const flags = new Map<string, string>()
  const switches = new Set<string>()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (VALUED.has(arg)) {
      const value = argv[i + 1]
      if (value === undefined || value.startsWith('--')) throw new UsageError(`${arg} requires a value`)
      // --spill-list and --spill-board repeat, in order; the values travel as one comma list.
      const earlier = arg === '--spill-list' || arg === '--spill-board' ? flags.get(arg) : undefined
      flags.set(arg, earlier === undefined ? value : `${earlier},${value}`)
      i++
    } else if (BOOLEAN.has(arg)) {
      switches.add(arg)
    } else if (arg.startsWith('-')) {
      throw new UsageError(`Unknown option ${arg}`)
    } else {
      positional.push(arg)
    }
  }
  return { positional, flags, switches }
}

class UsageError extends Error {}

function authFrom(env: CliIO['env']): AstridAuth {
  const token = env.ASTRID_TOKEN?.trim()
  if (token) return { token }
  const clientId = (env.ASTRID_CLIENT_ID || env.ASTRID_OAUTH_CLIENT_ID)?.trim()
  const clientSecret = (env.ASTRID_CLIENT_SECRET || env.ASTRID_OAUTH_CLIENT_SECRET)?.trim()
  if (clientId && clientSecret) return { clientId, clientSecret }
  throw new UsageError('Set ASTRID_TOKEN, or ASTRID_CLIENT_ID and ASTRID_CLIENT_SECRET')
}

function readSeen(file: string): Set<string> {
  if (!existsSync(file)) return new Set()
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    // An unreadable file is an empty memory: the worst case is one extra run.
    return new Set(Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === 'string') : [])
  } catch {
    return new Set()
  }
}

/** The resume context as JSON, from the flag or a file; the server validates its shape. */
function readResumeContext(args: Parsed): unknown {
  const inline = args.flags.get('--resume-context')
  const file = args.flags.get('--resume-context-file')
  if (inline !== undefined && file !== undefined) throw new UsageError('Use --resume-context or --resume-context-file, not both')
  const text = file !== undefined ? readFileSync(file, 'utf8') : inline
  if (text === undefined) return undefined
  try {
    return JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    throw new UsageError('The resume context is not valid JSON')
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function packageVersion(): string {
  try {
    // Built as CommonJS: dist/cli.js sits one level under package.json.
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as { version?: string }
    return pkg.version ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

function loopArgs(args: Parsed): LoopArgs {
  return { flag: name => args.flags.get(name), has: name => args.switches.has(name) }
}

async function queue(client: AstridClient, args: Parsed, io: CliIO): Promise<number> {
  if (args.switches.has('--lines')) {
    try {
      return await loopQueue(client, loopArgs(args), io)
    } catch (error) {
      return couldNotTell(error, io)
    }
  }
  const agent = args.flags.get('--agent')
  if (!agent) throw new UsageError('queue needs --agent <mailbox>')
  const seenFile = args.flags.get('--seen')
  if (args.switches.has('--write-seen') && !seenFile) throw new UsageError('--write-seen needs --seen <file>')

  let snapshot
  try {
    snapshot = await client.getQueue({
      agent,
      listId: args.flags.get('--list'),
      includeUnassigned: args.switches.has('--include-unassigned'),
    })
    // A webhook-mode agent is woken by the server; a poll as well would dispatch twice.
    if (args.switches.has('--require-polling') && snapshot.mode !== 'polling') {
      throw new Error(`Agent ${agent} mode is "${snapshot.mode}", not polling — refusing duplicate dispatch`)
    }
  } catch (error) {
    io.stderr(`QUEUE: unknown — ${message(error)}`)
    return EXIT.ERROR
  }
  for (const skipped of snapshot.attention?.skipped ?? []) io.stderr(`ATTENTION: ${skipped}`)

  const verdict = decideQueueVerdict({ snapshot, seen: seenFile ? readSeen(seenFile) : new Set() })
  // stdout is one JSON document a caller can pipe to jq; the log line goes to stderr.
  io.stdout(JSON.stringify({
    version: 1,
    work: verdict.work,
    reason: verdict.reason,
    summary: verdict.line,
    wakeKeys: verdict.keys,
    snapshot,
  }, null, 2))
  io.stderr(verdict.line)

  if (seenFile && args.switches.has('--write-seen')) {
    // The CURRENT set, not an accumulation: an answered reply drops out.
    try {
      mkdirSync(dirname(seenFile), { recursive: true })
      writeFileSync(seenFile, `${JSON.stringify(verdict.keys, null, 2)}\n`)
    } catch (error) {
      io.stderr(`SEEN: could not write ${seenFile} — ${message(error)}`)
    }
  }
  return verdict.work ? EXIT.WORK : EXIT.IDLE
}

async function claim(client: AstridClient, args: Parsed, io: CliIO): Promise<number> {
  const taskId = args.positional[1]
  if (!taskId) throw new UsageError('claim needs a task id')
  const agent = args.flags.get('--agent')
  const resume = args.switches.has('--resume')

  if (args.switches.has('--fixall')) {
    const watermark = args.flags.get('--watermark')
    if (resume && !watermark) throw new UsageError('claim --fixall --resume needs --watermark <comment id>')
    if (!resume && watermark) throw new UsageError('--watermark only applies to claim --fixall --resume')
    const resumeContext = resume ? readResumeContext(args) : undefined
    const origin = workerIdentityFields(deriveWorkerIdentity(io.env))
    const result = await client.claimFixallTask(taskId, {
      action: resume ? 'resume' : 'ready',
      ...(watermark ? { commentWatermark: watermark } : {}),
      ...(resumeContext !== undefined ? { resume: resumeContext } : {}),
      ...(agent ? { agent } : {}),
      ...(args.flags.get('--list') ? { listId: args.flags.get('--list') } : {}),
      ...origin,
    })
    if (!result.claimed) {
      // A lost race and "no active agent account" are both 409; print the
      // server's reason so a caller does not chase a peer that is not there.
      io.stderr(`CLAIM_CONFLICT ${taskId}: claimed by someone else, or no longer eligible${result.error ? ` — server said: ${result.error}` : ''}`)
      return EXIT.CONFLICT
    }
    io.stdout(`CLAIMED ${taskId}`)
    // A scheduled runner collects its claims and releases any left in Doing after the run.
    const claimsFile = io.env.ASTRID_FIXALL_CLAIMS_FILE
    if (claimsFile) appendFileSync(claimsFile, `${taskId}\n`)
    return EXIT.WORK
  }

  const leaseSeconds = resume ? undefined : leaseSecondsOf(args)
  const result = await client.claimTask(taskId, {
    action: resume ? 'resume' : 'claim',
    ...(agent ? { agentMailbox: agent } : {}),
    ...(leaseSeconds !== undefined ? { leaseSeconds } : {}),
    ...(args.flags.get('--worker') ? { workerId: args.flags.get('--worker') } : {}),
  })
  if (result.outcome === 'claimed' || (resume && result.outcome === 'already_yours')) {
    io.stdout(`${resume ? 'RESUMED' : 'CLAIMED'} ${taskId}`)
    return EXIT.WORK
  }
  if (result.outcome === 'unavailable') {
    io.stderr(`CLAIM ${taskId}: the claim API is unavailable on this server (HTTP ${result.status})`)
    return EXIT.ERROR
  }
  // already_yours on a fresh claim means another worker on this mailbox holds it.
  // A 409 is a lost race, a task no longer Ready, or a bound board at capacity.
  if (result.outcome === 'already_yours' || result.status === 409) {
    io.stderr(`CLAIM_CONFLICT ${taskId}: ${result.outcome}`)
    return EXIT.CONFLICT
  }
  io.stderr(`CLAIM ${taskId}: ${result.outcome} (HTTP ${result.status})`)
  return EXIT.ERROR
}

function leaseSecondsOf(args: Parsed): number | undefined {
  const raw = args.flags.get('--lease-seconds')
  if (raw === undefined) return undefined
  const seconds = Number(raw)
  if (!Number.isInteger(seconds) || seconds < 60 || seconds > 3600) {
    throw new UsageError('--lease-seconds must be a whole number from 60 to 3600')
  }
  return seconds
}

async function heartbeat(client: AstridClient, args: Parsed, io: CliIO): Promise<number> {
  const taskId = args.positional[1]
  if (!taskId) throw new UsageError('heartbeat needs a task id')
  const agent = args.flags.get('--agent')
  const leaseSeconds = leaseSecondsOf(args)
  const result = await client.heartbeatTask(taskId, {
    ...(agent ? { agentMailbox: agent } : {}),
    ...(leaseSeconds !== undefined ? { leaseSeconds } : {}),
    ...(args.flags.get('--worker') ? { workerId: args.flags.get('--worker') } : {}),
  })
  if (result.outcome === 'renewed') {
    io.stdout(`RENEWED ${taskId}${result.task?.claimLeaseExpiresAt ? ` until ${result.task.claimLeaseExpiresAt}` : ''}`)
    return EXIT.WORK
  }
  if (result.outcome === 'unavailable') {
    io.stderr(`HEARTBEAT ${taskId}: the claim API is unavailable on this server (HTTP ${result.status})`)
    return EXIT.ERROR
  }
  // The task left Doing, or someone else holds it: the claim is gone, stop work.
  if (result.status === 409) {
    io.stderr(`HEARTBEAT_LOST ${taskId}: ${result.outcome}`)
    return EXIT.CONFLICT
  }
  io.stderr(`HEARTBEAT ${taskId}: ${result.outcome} (HTTP ${result.status})`)
  return EXIT.ERROR
}

async function release(client: AstridClient, args: Parsed, io: CliIO): Promise<number> {
  const taskId = args.positional[1]
  if (!taskId) throw new UsageError('release needs a task id')
  const comment = args.flags.get('--comment')
  // Say why before the claim goes: after release the task may leave this agent's view.
  if (comment) await client.addComment(taskId, comment)
  const result = await client.releaseTask(taskId, args.flags.get('--agent'), args.flags.get('--worker'))
  if (result.outcome === 'released') {
    io.stdout(`RELEASED ${taskId}`)
    return EXIT.WORK
  }
  if (result.outcome === 'unavailable') {
    io.stderr(`RELEASE ${taskId}: the claim API is unavailable on this server (HTTP ${result.status})`)
    return EXIT.ERROR
  }
  if (result.status === 409) {
    io.stderr(`RELEASE_CONFLICT ${taskId}: ${result.outcome}`)
    return EXIT.CONFLICT
  }
  io.stderr(`RELEASE ${taskId}: ${result.outcome} (HTTP ${result.status})`)
  return EXIT.ERROR
}

async function handoff(client: AstridClient, args: Parsed, io: CliIO): Promise<number> {
  const taskId = args.positional[1]
  if (!taskId) throw new UsageError('handoff needs a task id')
  const [toAgent, finished, next] = ['--to', '--finished', '--next'].map(flag => args.flags.get(flag)?.trim())
  if (!toAgent || !finished || !next) throw new UsageError('handoff needs --to <agent>, --finished <text> and --next <text>')
  const agentMailbox = args.flags.get('--agent')
  const workerId = args.flags.get('--worker')
  try {
    const result = await client.handOffTask(taskId, {
      toAgent, finished, next,
      ...(agentMailbox ? { agentMailbox } : {}),
      ...(workerId ? { workerId } : {}),
    })
    const to = result.to.name ?? result.to.id
    io.stdout(result.outcome === 'needs_person' ? `NEEDS_PERSON ${taskId}: now with ${to}` : `HANDED_OFF ${taskId} to ${to}`)
    return EXIT.WORK
  } catch (error) {
    if (!(error instanceof AstridApiError) || error.status !== 409) throw error
    io.stderr(`HANDOFF_CONFLICT ${taskId}: ${message(error)}`)
    return EXIT.CONFLICT
  }
}

async function run(client: AstridClient, args: Parsed, io: CliIO): Promise<number> {
  const agent = args.flags.get('--agent')
  if (!agent) throw new UsageError('run needs --agent <mailbox>')
  const harness = (args.flags.get('--harness') ?? 'claude') as Harness
  if (!HARNESSES.includes(harness)) throw new UsageError(`--harness must be one of ${HARNESSES.join(', ')}`)
  if (harness === 'custom' && !args.flags.get('--command')) throw new UsageError('--harness custom needs --command')
  const deps: RunDeps = { client, env: io.env, log: io.stderr, ...(io.start ? { start: io.start } : {}) }
  const outcome = await runAgent({
    agent,
    harness,
    listId: args.flags.get('--list'),
    command: args.flags.get('--command'),
    taskId: args.flags.get('--task'),
    includeUnassigned: args.switches.has('--include-unassigned'),
    leaseSeconds: leaseSecondsOf(args),
    fixall: args.switches.has('--fixall'),
    policy: args.switches.has('--policy'),
  }, deps)
  switch (outcome.kind) {
    case 'idle': io.stderr('RUN: nothing to claim'); return EXIT.IDLE
    case 'done': io.stdout(`DONE ${outcome.taskId}`); return EXIT.WORK
    case 'lost': io.stderr(`RUN_LOST ${outcome.taskId}: the claim was lost mid-run`); return EXIT.CONFLICT
    case 'failed': io.stderr(`RUN_FAILED ${outcome.taskId}: ${outcome.reason}`); return EXIT.ERROR
  }
}

async function status(client: AstridClient, args: Parsed, io: CliIO): Promise<number> {
  const agent = args.flags.get('--agent')
  if (!agent) throw new UsageError('status needs --agent <mailbox>')
  const snapshot = await client.getQueue({
    agent,
    listId: args.flags.get('--list'),
    includeUnassigned: args.switches.has('--include-unassigned'),
  })
  io.stdout(JSON.stringify({
    version: 1,
    agent,
    mode: snapshot.mode ?? null,
    queued: snapshot.queue?.length ?? 0,
    attention: snapshot.attention?.tasks?.length ?? 0,
    snapshot,
  }, null, 2))
  return EXIT.WORK
}

function clientFor(env: CliIO['env'], args: Parsed, io: CliIO): AstridClient {
  return new AstridClient({
    origin: args.flags.get('--origin') || env.ASTRID_API_URL || env.ASTRID_API_BASE_URL,
    auth: authFrom(env),
    userAgent: `astrid-agent/${packageVersion()}`,
    ...(io.fetch ? { fetch: io.fetch } : {}),
  })
}

function chatArgs(args: Parsed): ChatCommandArgs {
  const actions = (['install', 'status', 'uninstall'] as const).filter(name => args.switches.has(`--${name}`))
  if (actions.length > 1) throw new UsageError('Use one of --install, --status and --uninstall')
  const [ask, forget] = [args.switches.has('--claude-token'), args.switches.has('--no-claude-token')]
  if (ask && forget) throw new UsageError('Use --claude-token or --no-claude-token, not both')
  return {
    claudeToken: ask ? 'ask' : forget ? 'forget' : undefined,
    action: actions[0],
    folder: args.flags.get('--folder'),
    commands: args.switches.has('--allow-commands'),
    harness: args.flags.get('--harness'),
    model: args.flags.get('--model'),
    origin: args.flags.get('--origin'),
  }
}

/** Runs one command and resolves to its exit code. Never calls process.exit. */
export async function runCli(argv: string[], io: CliIO): Promise<number> {
  let args: Parsed
  try {
    args = parse(argv)
  } catch (error) {
    io.stderr(`${message(error)}\n\n${USAGE}`)
    return EXIT.ERROR
  }
  if (args.switches.has('--help') || args.switches.has('-h')) {
    io.stdout(USAGE)
    return 0
  }
  if (args.switches.has('--version') || args.switches.has('-v')) {
    io.stdout(packageVersion())
    return 0
  }

  const command = args.positional[0]
  const handlers: Record<string, typeof queue> = { queue, claim, heartbeat, release, handoff, run, status }
  const handler = command ? handlers[command] : undefined
  if (!handler && command !== 'chat') {
    io.stderr(`${command ? `Unknown command "${command}"` : 'No command given'}\n\n${USAGE}`)
    return EXIT.ERROR
  }

  // Recording what a finished run was woken for needs no network and no credentials.
  if (command === 'queue' && args.switches.has('--lines') && args.switches.has('--mark-seen')) {
    try {
      return markSeen(loopArgs(args), io)
    } catch (error) {
      return couldNotTell(error, io)
    }
  }

  try {
    // Chat finds its own key: the one saved on this computer, or one typed in.
    if (!handler) return await chatCommand(chatArgs(args), io, env => clientFor(env, args, io))
    return await handler(clientFor(io.env, args, io), args, io)
  } catch (error) {
    if (error instanceof UsageError && command === 'queue' && args.switches.has('--lines')) {
      // A loop log greps for QUEUE:, and exit 1 must read as "could not tell", never idle.
      return couldNotTell(error, io)
    }
    if (error instanceof UsageError) {
      io.stderr(`${error.message}\n\n${USAGE}`)
    } else {
      const status = error instanceof AstridApiError ? ` (HTTP ${error.status})` : ''
      io.stderr(`${command}: failed${status} — ${message(error)}`)
    }
    return EXIT.ERROR
  }
}
