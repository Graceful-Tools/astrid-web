/**
 * The loop behind `heartbeat-held-claims.ts --loop` (ADEV-449): a sidecar that keeps a run's
 * claim leases alive for as long as the run lives, so a dead run's task returns to Ready by
 * lease expiry instead of by the 180-minute stale-Doing sweep.
 *
 * It stops when the process it watches is gone (`untilPid`: the launcher or the session), and a
 * failing tick never ends it: the next tick tries again.
 */
export const DEFAULT_HEARTBEAT_INTERVAL_SECONDS = 300

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but is not ours.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export async function runHeartbeatLoop(opts: {
  tick: () => Promise<void>
  intervalSeconds?: number
  untilPid?: number
  alive?: (pid: number) => boolean
  sleep?: (ms: number) => Promise<void>
  /** Test hook: stop after this many ticks. */
  maxTicks?: number
}): Promise<number> {
  const alive = opts.alive ?? isProcessAlive
  const sleep = opts.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)))
  const interval = (opts.intervalSeconds ?? DEFAULT_HEARTBEAT_INTERVAL_SECONDS) * 1000
  let ticks = 0
  while (opts.untilPid === undefined || alive(opts.untilPid)) {
    try {
      await opts.tick()
    } catch (error) {
      console.error(`HEARTBEAT: ${(error as Error).message}`)
    }
    ticks += 1
    if (opts.maxTicks !== undefined && ticks >= opts.maxTicks) break
    await sleep(interval)
  }
  return ticks
}
