/**
 * The loop behind `heartbeat-held-claims.ts --loop` (ADEV-449): a sidecar that keeps a run's
 * claim leases alive for as long as the run lives, so a dead run's task returns to Ready by
 * lease expiry instead of by the 180-minute stale-Doing sweep.
 *
 * It stops when the process it watches is gone (`untilPid`: the launcher or the session), and a
 * failing tick never ends it: the next tick tries again.
 */
export const DEFAULT_HEARTBEAT_INTERVAL_SECONDS = 300
/** Apps hide "Claude is working" 45 seconds after the last renewal (ADEV-1311). */
export const QUICK_STEP_SECONDS = 20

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
  /** Cheap work every QUICK_STEP_SECONDS between ticks (ADEV-1311). True asks for a tick now. */
  quick?: () => Promise<boolean>
  intervalSeconds?: number
  untilPid?: number
  alive?: (pid: number) => boolean
  sleep?: (ms: number) => Promise<void>
  /** Test hook: stop after this many ticks. */
  maxTicks?: number
  /**
   * ADEV-691: stop after this long. A sidecar with no pid to watch ran for 30 hours on
   * 2026-12-06 and kept dead claims in Doing; the script sets this when --until-pid is absent.
   */
  maxSeconds?: number
  now?: () => number
}): Promise<number> {
  const alive = opts.alive ?? isProcessAlive
  const sleep = opts.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)))
  const now = opts.now ?? Date.now
  const interval = (opts.intervalSeconds ?? DEFAULT_HEARTBEAT_INTERVAL_SECONDS) * 1000
  const deadline = opts.maxSeconds === undefined ? Infinity : now() + opts.maxSeconds * 1000
  let ticks = 0
  const running = () => (opts.untilPid === undefined || alive(opts.untilPid)) && now() < deadline
  while (running()) {
    try {
      await opts.tick()
    } catch (error) {
      console.error(`HEARTBEAT: ${(error as Error).message}`)
    }
    ticks += 1
    if (opts.maxTicks !== undefined && ticks >= opts.maxTicks) break
    if (!opts.quick) {
      await sleep(interval)
      continue
    }
    for (let waited = 0; waited < interval;) {
      const step = Math.min(QUICK_STEP_SECONDS * 1000, interval - waited)
      await sleep(step)
      waited += step
      if (waited >= interval || !running()) break
      if (await opts.quick().catch(() => false)) break
    }
  }
  return ticks
}
