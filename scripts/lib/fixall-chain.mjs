// fixall-chain.mjs: run the scheduled loop again at once while it keeps finding work.
//
// A scheduled run works one Ready task (FIXALL_WORKFLOW.md → One task per scheduled run). Until
// 2026-12-08 the next task then waited for the next launchd tick, up to 30 minutes later, with the
// machine idle (Jon, 2026-12-08: "start the next run immediately when the queue isn't empty").
// The cloud runner already chains this way (astrid-web agent-run.yml, agent-run-next).
//
// So the launchd shim runs the loop, reads the RESULT line it ended with, and starts a fresh run
// when that run did work (OK). The fresh run takes its own locks, passes its own guards and starts
// its own `claude -p`, so everything that keeps one run safe keeps a chain safe:
//   - an empty queue ends the chain with SKIPPED (nothing queued), which costs one preflight;
//   - a person's session or another loop holding the machine ends it with SKIPPED;
//   - a failure ends it with FAILED, so a broken run is never retried in a tight loop;
//   - a signal (launchctl stop, logout) ends it.
// FIXALL_MAX_CHAIN caps the runs in one chain: default 8, the number the cloud runner
// (ASTRID_AGENT_MAX_CHAIN) and astrid-windows' loop (scripts/lib/fixall-chain.ps1) use. Under 1
// means 1, which turns chaining off. launchd starts no second copy while this one is alive, so a
// tick that falls inside a chain is simply skipped.
//
// The same file lives in astrid-ios, astrid-android and astrid-web (scripts/lib/fixall-chain.mjs).
// Change all three together.
import { spawn } from 'node:child_process'

export const CHAIN_DEFAULT_MAX = 8
export const CHAIN_LIMIT = 24
export const CHAIN_PAUSE_MS = 20_000
const TAIL_BYTES = 64 * 1024

/** The verdict of the LAST `RESULT:` line in a run's output, or null when there is none. */
export function lastResult(output) {
  let verdict = null
  for (const match of String(output).matchAll(/^RESULT: (OK|SKIPPED|FAILED)\b/gm)) verdict = match[1]
  return verdict
}

/**
 * Runs allowed in one chain, from FIXALL_MAX_CHAIN. Unreadable means the default; under 1 means 1.
 * @param {Record<string, string | undefined>} [env]
 */
export function chainMax(env = process.env) {
  const raw = String(env.FIXALL_MAX_CHAIN ?? '').trim()
  const n = Number(raw)
  if (raw === '' || !Number.isInteger(n)) return CHAIN_DEFAULT_MAX
  return Math.min(Math.max(n, 1), CHAIN_LIMIT)
}

/** Whether to start another run: only after one that did work, under the cap, unsignalled. */
export function shouldRunAgain({ result, runs, max, stopped }) {
  return !stopped && result === 'OK' && runs < max
}

/**
 * Run `command args` until shouldRunAgain says stop. Output goes through to this process's
 * stdout and stderr (the launchd log) unchanged. Resolves to the last run's exit code.
 * @param {object} options
 * @param {string} options.command
 * @param {string[]} options.args
 * @param {Record<string, string | undefined>} [options.env]
 * @param {number} [options.pauseMs]
 * @param {(command: string, args: string[], options: object) => any} [options.spawnImpl]
 * @param {{ write: (chunk: string | Buffer) => unknown }} [options.out]
 * @param {{ on: (signal: string, listener: () => void) => unknown }} [options.signals]
 * @param {(ms: number) => Promise<unknown>} [options.sleep]
 * @returns {Promise<number>}
 */
export async function runChain({
  command,
  args,
  env = process.env,
  pauseMs = CHAIN_PAUSE_MS,
  spawnImpl = spawn,
  out = process.stdout,
  signals = process,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
}) {
  const max = chainMax(env)
  let stopped = false
  let child = null
  for (const signal of ['SIGINT', 'SIGTERM']) {
    signals.on(signal, () => {
      stopped = true
      child?.kill(signal)
    })
  }

  for (let runs = 1; ; runs++) {
    const { code, output } = await new Promise(resolve => {
      let tail = ''
      child = spawnImpl(command, args, { stdio: ['inherit', 'pipe', 'inherit'] })
      child.stdout.on('data', chunk => {
        out.write(chunk)
        tail = (tail + chunk.toString()).slice(-TAIL_BYTES)
      })
      child.once('error', error => {
        out.write(`RESULT: FAILED — cannot start fixall launcher: ${error.message}\n`)
        resolve({ code: 1, output: tail })
      })
      child.once('close', exitCode => resolve({ code: exitCode ?? 1, output: tail }))
    })
    child = null

    const result = lastResult(output)
    if (!shouldRunAgain({ result, runs, max, stopped })) return code
    out.write(`CHAIN: run ${runs} of at most ${max} did work; starting the next run now (FIXALL_MAX_CHAIN)\n`)
    await sleep(pauseMs)
    if (stopped) return code
  }
}
