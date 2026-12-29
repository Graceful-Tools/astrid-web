/**
 * Which GitHub Actions step shell started this process, if one did directly (ADEV-1430).
 *
 * agent-run.yml runs the claim heartbeat from `( while sleep 300; do …; done ) &` and kills that
 * subshell when the step ends. Its pid is what a long-lived heartbeat has to watch.
 *
 * Only the nearest bash counts. The agent's own commands also descend from the step, but through a
 * `bash -c` of their own, so a script started by hand never mistakes itself for the workflow's.
 */
import { readFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'

export interface ProcessInfo {
  ppid: number
  args: string[]
}

/** Linux only; undefined anywhere else, or once the process is gone. */
export function readProcess(pid: number): ProcessInfo | undefined {
  try {
    const ppid = /^PPid:\s+(\d+)$/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1]
    const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean)
    return ppid ? { ppid: Number(ppid), args } : undefined
  } catch {
    return undefined
  }
}

export function workflowStepShellPid(
  pid: number,
  env: Record<string, string | undefined> = process.env,
  read: (pid: number) => ProcessInfo | undefined = readProcess,
): number | undefined {
  if (env.GITHUB_ACTIONS !== 'true' || !env.RUNNER_TEMP) return undefined
  let current = read(pid)?.ppid
  while (current !== undefined && current > 1) {
    const info = read(current)
    if (!info) return undefined
    if (basename(info.args[0] ?? '') === 'bash') {
      // The runner writes each `run:` block to RUNNER_TEMP/<id>.sh; a subshell keeps that command line.
      const script = info.args.at(-1) ?? ''
      return script.endsWith('.sh') && dirname(script) === resolve(env.RUNNER_TEMP) ? current : undefined
    }
    current = info.ppid
  }
  return undefined
}
