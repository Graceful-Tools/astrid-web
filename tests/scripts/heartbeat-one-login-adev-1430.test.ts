/**
 * ADEV-1430: agent-run.yml starts heartbeat-held-claims.ts every 5 minutes, and each start logged
 * in again. Started by the workflow step, the script now stays up until that shell loop ends.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isProcessAlive } from '../../scripts/lib/heartbeat-loop'
import { workflowStepShellPid, type ProcessInfo } from '../../scripts/lib/workflow-step-shell'

const env = { GITHUB_ACTIONS: 'true', RUNNER_TEMP: '/work/_temp' }
const step = ['/usr/bin/bash', '-e', '/work/_temp/0a1b.sh']

function reader(table: Record<number, ProcessInfo>) {
  return (pid: number) => table[pid]
}

describe('workflowStepShellPid (ADEV-1430)', () => {
  // step shell 10 → `( while … ) &` subshell 20 → npx 30 → sh 40 → node 50
  const tree: Record<number, ProcessInfo> = {
    10: { ppid: 1, args: step },
    20: { ppid: 10, args: step },
    30: { ppid: 20, args: ['npm exec tsx'] },
    40: { ppid: 30, args: ['sh', '-c', 'tsx scripts/heartbeat-held-claims.ts'] },
    50: { ppid: 40, args: ['node', 'tsx'] },
  }

  it('finds the background subshell, not the step shell above it', () => {
    expect(workflowStepShellPid(50, env, reader(tree))).toBe(20)
  })

  it('finds nothing when a person or an agent runs the script from their own bash', () => {
    const byHand = { ...tree, 25: { ppid: 20, args: ['/bin/bash', '-c', 'npx tsx scripts/x.ts'] }, 30: { ppid: 25, args: ['npm exec tsx'] } }
    expect(workflowStepShellPid(50, env, reader(byHand))).toBeUndefined()
  })

  it('finds nothing outside GitHub Actions, or when a process cannot be read', () => {
    expect(workflowStepShellPid(50, { RUNNER_TEMP: '/work/_temp' }, reader(tree))).toBeUndefined()
    expect(workflowStepShellPid(50, { GITHUB_ACTIONS: 'true' }, reader(tree))).toBeUndefined()
    expect(workflowStepShellPid(50, env, reader({ 50: tree[50] }))).toBeUndefined()
  })
})

describe.runIf(process.platform === 'linux')('with real processes, shaped like the workflow step (ADEV-1430)', () => {
  let dir: string | undefined
  let shell: ChildProcess | undefined
  afterEach(() => {
    shell?.kill('SIGKILL')
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('names the subshell the step kills on exit, and sees it gone afterwards', async () => {
    dir = mkdtempSync(join(tmpdir(), 'adev-1430-'))
    const script = join(dir, 'step.sh')
    // The child ends by itself, so nothing outlives a failed test for long.
    writeFileSync(script, [
      '( while sleep 0.1; do',
      `    "${process.execPath}" -e 'console.log("child " + process.pid); setTimeout(() => {}, 5000)' || true`,
      '  done ) &',
      'HEARTBEAT=$!',
      'echo "subshell ${HEARTBEAT}"',
      `trap 'kill "\${HEARTBEAT}" 2>/dev/null || true' EXIT`,
      'read -r _',
    ].join('\n'))
    shell = spawn('bash', ['-e', script], { stdio: ['pipe', 'pipe', 'inherit'] })
    let out = ''
    shell.stdout!.on('data', chunk => { out += String(chunk) })
    await expect.poll(() => /child \d+/.test(out) && /subshell \d+/.test(out), { timeout: 5000 }).toBe(true)
    const child = Number(/child (\d+)/.exec(out)![1])
    const subshell = Number(/subshell (\d+)/.exec(out)![1])

    expect(workflowStepShellPid(child, { GITHUB_ACTIONS: 'true', RUNNER_TEMP: dir })).toBe(subshell)
    expect(isProcessAlive(subshell)).toBe(true)
    shell.stdin!.end('\n')
    await expect.poll(() => isProcessAlive(subshell), { timeout: 5000 }).toBe(false)
    process.kill(child, 'SIGKILL')
  }, 15_000)
})

describe('heartbeat-held-claims.ts uses it (ADEV-1430)', () => {
  it('watches the step shell when no --until-pid was passed', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync('scripts/heartbeat-held-claims.ts', 'utf8')
    expect(src).toContain('workflowStepShellPid(process.pid)')
  })
})
