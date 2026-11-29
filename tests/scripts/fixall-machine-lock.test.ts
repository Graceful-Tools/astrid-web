/**
 * ADEV-450: one UNATTENDED /fixall run per machine, not per checkout.
 *
 * The per-tree lock cannot see two checkouts on one host. The machine lock lives in the
 * fixall state dir, with the same liveness rule (pid, never age).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  acquireFixallSession,
  releaseFixallSession,
  MACHINE_LOCK_FILE,
} from '@/scripts/lib/fixall-session-lock'

const now = new Date('2026-11-29T12:00:00.000Z')
const alive = (pids: number[]) => (pid: number) => pids.includes(pid)

let stateDir: string
beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), 'fixall-machine-'))
})
afterEach(() => {
  rmSync(stateDir, { recursive: true, force: true })
})

function unattended(pid: number, worktree: string, live: number[]) {
  return acquireFixallSession({
    gitDir: stateDir,
    pid,
    harness: 'claude-code',
    worktree,
    now,
    isProcessAlive: alive(live),
    fileName: MACHINE_LOCK_FILE,
  })
}

describe('machine-wide lock for unattended runs (ADEV-450)', () => {
  it('refuses a second unattended acquire from a different checkout', () => {
    expect(unattended(100, '/a', [100, 200]).status).toBe('acquired')
    expect(unattended(200, '/b', [100, 200]).status).toBe('held')
  })

  it('takes over a dead holder', () => {
    unattended(100, '/a', [100])
    expect(unattended(200, '/b', [200]).status).toBe('reclaimed')
  })

  it('leaves an interactive per-tree acquire unaffected', () => {
    unattended(100, '/a', [100, 200])
    const interactive = acquireFixallSession({
      gitDir: stateDir,
      pid: 200,
      harness: 'claude-code',
      worktree: '/b',
      now,
      isProcessAlive: alive([100, 200]),
    })
    expect(interactive.status).toBe('acquired')
  })

  it('only the holder releases', () => {
    unattended(100, '/a', [100])
    const fileName = MACHINE_LOCK_FILE
    expect(releaseFixallSession({ gitDir: stateDir, pid: 200, fileName }).status).toBe('held-by-other')
    expect(releaseFixallSession({ gitDir: stateDir, pid: 100, fileName }).status).toBe('released')
  })
})
