/**
 * ADEV-450: one UNATTENDED /fixall run per machine, not per checkout.
 * The machine lock lives in the shared state dir, so two checkouts collide.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  acquireFixallSession,
  machineLockDir,
} from '@/scripts/lib/fixall-session-lock'

const now = new Date('2026-11-29T05:30:00.000Z')
let stateDir: string

beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), 'fixall-machine-'))
})
afterEach(() => rmSync(stateDir, { recursive: true, force: true }))

const take = (pid: number, worktree: string, live: number[]) =>
  acquireFixallSession({
    gitDir: machineLockDir(stateDir),
    pid,
    harness: 'claude-code',
    worktree,
    now,
    isProcessAlive: (p) => live.includes(p),
  })

describe('machine lock (ADEV-450)', () => {
  it('refuses a second unattended run from a different checkout', () => {
    expect(take(100, '/a', [100]).status).toBe('acquired')
    expect(take(200, '/b', [100, 200]).status).toBe('held')
  })

  it('takes over a dead holder', () => {
    take(100, '/a', [100])
    expect(take(200, '/b', [200]).status).toBe('reclaimed')
  })
})

describe('fixall-session.ts --machine', () => {
  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync('npx', ['tsx', 'scripts/fixall-session.ts', ...args], {
      encoding: 'utf8',
      env: { ...process.env, ASTRID_FIXALL_EPHEMERAL: '', ASTRID_FIXALL_STATE_DIR: stateDir, ...env },
    })

  it('exits 2 for a second live holder; interactive acquire is unaffected', () => {
    // process.ppid is live; pid 1 is live too.
    expect(run(['acquire', '--machine', '--pid', String(process.pid)]).status).toBe(0)
    expect(run(['acquire', '--machine', '--pid', String(process.ppid)]).status).toBe(2)
    const interactive = run(['status'])
    expect(interactive.stdout).toContain('Machine lock:')
    expect(run(['release', '--machine', '--pid', String(process.pid)]).status).toBe(0)
  }, 60_000)

  it('ephemeral runners take no lock', () => {
    const out = run(['acquire', '--machine', '--pid', String(process.pid)], {
      ASTRID_FIXALL_EPHEMERAL: '1',
    })
    expect(out.status).toBe(0)
    expect(out.stdout).toContain('Ephemeral')
  }, 60_000)
})
