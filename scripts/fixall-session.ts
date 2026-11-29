#!/usr/bin/env tsx
/**
 * Take, release, or inspect the /fixall lock on THIS working tree.
 *
 *   npx tsx scripts/fixall-session.ts acquire --pid $PPID --harness claude-code
 *   npx tsx scripts/fixall-session.ts status
 *   npx tsx scripts/fixall-session.ts release --pid $PPID
 *
 * AN INTERACTIVE ACQUIRE ALSO PAUSES THE SCHEDULED LOOPS, on every repo on this
 * Mac (AWTD-1212). The lock alone could not: it is per working tree, while the
 * contention is per machine — working astrid-ios buries the Mac for the web
 * loop's predeploy just as thoroughly as working astrid-web does. The
 * registration is keyed on process liveness, so it needs no resume step and
 * cannot outlive the session. `--scheduled` registers WITHOUT pausing anything,
 * which is what the loops themselves pass: otherwise each loop would read its
 * own registration and stand down forever.
 *
 * PASS `$PPID`, NOT THE SCRIPT'S OWN PID. The lock is only useful if it names a
 * process that outlives the command that took it, and this script exits in
 * milliseconds. Inside an agent's shell `$PPID` is the harness session itself
 * (verified on macOS: the Bash tool's shell is a direct child of the `claude` binary; on Windows it is `1`, see docs/FIXALL_WORKFLOW.md and astrid-windows' fixall-session.ps1), so
 * the lock dies exactly when the session does. `process.pid` here would be tsx,
 * and every lock would read as stale to the next caller.
 *
 * Exit codes are the interface, because the caller is a loop:
 *   0  the tree is yours
 *   2  another live session holds it — DO NOT proceed; work in a worktree
 *   1  something went wrong
 *
 * 2 rather than 1 for "held" mirrors scripts/claim-fixall-task.ts, where 2 is
 * likewise "someone else got there first, skip without complaining".
 */

import { execFileSync } from 'node:child_process'
import {
  acquireFixallSession,
  releaseFixallSession,
  readFixallSession,
  machineLockDir,
  isProcessAlive,
} from './lib/fixall-session-lock'
import {
  defaultFixallStateDir,
  registerHolder,
  unregisterHolder,
} from './lib/fixall-pause'

const HELD_EXIT_CODE = 2

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? undefined : process.argv[index + 1]
}

function main(): void {
  const command = process.argv[2]
  if (!command || !['acquire', 'release', 'status'].includes(command)) {
    console.error(
      'Usage: fixall-session.ts <acquire|release|status> [--pid <pid>] [--harness <name>] [--scheduled] [--machine]',
    )
    process.exit(1)
  }

  // Ephemeral cloud runners own their whole machine: they take neither lock.
  if (process.env.ASTRID_FIXALL_EPHEMERAL === '1' && command !== 'status') {
    console.log('Ephemeral runner: no fixall lock taken')
    return
  }

  const stateDir = process.env.ASTRID_FIXALL_STATE_DIR || defaultFixallStateDir()
  const machine = process.argv.includes('--machine')

  // --absolute-git-dir, so the lock path does not depend on the cwd the loop
  // happened to call from. In a linked worktree this is .git/worktrees/<name>,
  // which is what makes the lock per WORKING TREE rather than per repository.
  const gitDir = git('rev-parse', '--absolute-git-dir')
  const worktree = git('rev-parse', '--show-toplevel')

  if (command === 'status') {
    const machineHeld = readFixallSession(machineLockDir(stateDir))
    console.log(
      machineHeld
        ? `Machine lock: ${machineHeld.harness} (pid ${machineHeld.pid}, ${isProcessAlive(machineHeld.pid) ? 'live' : 'STALE (holder is gone)'}) since ${machineHeld.startedAt} in ${machineHeld.worktree}`
        : 'Machine lock: free',
    )
    const held = readFixallSession(gitDir)
    if (!held) {
      console.log(`No /fixall session holds ${worktree}`)
      return
    }
    const liveness = isProcessAlive(held.pid) ? 'live' : 'STALE (holder is gone)'
    console.log(
      `${held.harness} (pid ${held.pid}, ${liveness}) has held ${held.worktree} since ${held.startedAt}`,
    )
    return
  }

  const pid = Number(flag('pid'))
  if (!Number.isFinite(pid) || pid <= 0) {
    console.error('--pid is required and must be a process id. Pass $PPID from the agent shell.')
    process.exit(1)
  }

  // --machine: the host-wide lock for UNATTENDED runs (ADEV-450). Interactive
  // sessions never take or check it, so a scheduled run does not block them.
  if (machine) {
    const dir = machineLockDir(stateDir)
    if (command !== 'acquire') {
      const out = releaseFixallSession({ gitDir: dir, pid })
      if (out.status === 'held-by-other') {
        console.error(`Not released: ${out.by.harness} (pid ${out.by.pid}) holds the machine lock.`)
        process.exit(1)
      }
      console.log(out.status === 'released' ? 'Released machine lock' : 'No machine lock held')
      return
    }
    const out = acquireFixallSession({
      gitDir: dir,
      pid,
      harness: flag('harness') ?? 'unknown',
      worktree,
      now: new Date(),
      isProcessAlive,
    })
    if (out.status === 'held') {
      console.error(
        `REFUSED: ${out.by.harness} (pid ${out.by.pid}) has had an unattended run on this machine since ${out.by.startedAt} (${out.by.worktree}). One unattended run per machine; skip this tick.`,
      )
      process.exit(HELD_EXIT_CODE)
    }
    console.log(
      out.status === 'reclaimed'
        ? `Reclaimed machine lock from ${out.stale.harness} (pid ${out.stale.pid}, no longer running)`
        : `Acquired machine lock (pid ${pid})`,
    )
    return
  }

  if (command === 'release') {
    // Before the lock check, and regardless of its outcome: a session that is
    // going away must never leave the scheduled loops paused behind it.
    unregisterHolder({ stateDir: defaultFixallStateDir(), pid })
    const outcome = releaseFixallSession({ gitDir, pid })
    if (outcome.status === 'held-by-other') {
      console.error(
        `Not released: ${outcome.by.harness} (pid ${outcome.by.pid}) holds this tree, not pid ${pid}.`,
      )
      process.exit(1)
    }
    console.log(outcome.status === 'released' ? `Released ${worktree}` : `No lock on ${worktree}`)
    return
  }

  const outcome = acquireFixallSession({
    gitDir,
    pid,
    harness: flag('harness') ?? 'unknown',
    worktree,
    now: new Date(),
    isProcessAlive,
  })

  if (outcome.status === 'held') {
    const { by } = outcome
    console.error(
      [
        `REFUSED: ${by.harness} (pid ${by.pid}) has been running /fixall in this working tree since ${by.startedAt}.`,
        '',
        'Two /fixall sessions in one checkout overwrite each other: on 2026-09-09 one',
        "moved HEAD under the other's uncommitted work and both wrote the same fix.",
        '',
        'Parallel runs are fine — they just need their own tree:',
        '',
        '    npm run work:start <task-slug>',
        '',
        'then run /fixall from there. If that session is gone, this lock clears itself',
        'as soon as its process does; check with `fixall-session.ts status`.',
      ].join('\n'),
    )
    process.exit(HELD_EXIT_CODE)
  }

  if (outcome.status === 'reclaimed') {
    console.log(
      `Reclaimed ${worktree} from ${outcome.stale.harness} (pid ${outcome.stale.pid}, no longer running)`,
    )
    return
  }

  // The tree is ours. Publish the pause last, so nothing is paused by a call
  // that went on to be refused.
  const scheduled = process.argv.includes('--scheduled')
  if (!scheduled) {
    registerHolder({
      stateDir: defaultFixallStateDir(),
      pid,
      harness: flag('harness') ?? 'unknown',
      worktree,
      now: new Date(),
    })
  }

  console.log(
    outcome.status === 'reacquired'
      ? `Still holding ${worktree} (pid ${pid})`
      : `Acquired ${worktree} (pid ${pid})`,
  )
  if (!scheduled) {
    console.log('  the scheduled /fixall loops will stand down until this session exits')
  }
}

main()
