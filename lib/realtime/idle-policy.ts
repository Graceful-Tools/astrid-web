/**
 * When a page nobody is using lets its live connection go, and what it asks for on return
 * (ADEV-1428). A held-open stream is most of what the server costs, and a page nobody looks at
 * needs none: push and reminders do not use it, and coming back reconnects and catches up.
 *
 * The rule is astrid-core's (`liveConnection` and `liveResume`, live_updates.rs). This is a copy,
 * because the stream opens with the page and can drop before the core's file has arrived, or when
 * it never does. tests/lib/live-updates-contract-adev-1678.test.ts holds it to the core's cases;
 * change the rule there, not here.
 */

/** Hidden: another tab, a minimised window, a locked phone. */
export const HIDDEN_CLOSE_SECS = 5 * 60
/** On screen but untouched. Much longer: somebody may be watching a board without touching it. */
export const UNTOUCHED_CLOSE_SECS = 30 * 60
/** How long the server keeps a change to replay it. */
export const REPLAY_SECS = 15 * 60
/**
 * A ping proves the connection works, not that everything sent before it has arrived: a change made
 * on another server is read up to 15 s later (lib/realtime/upstash-bus.ts). So the point to ask
 * again from stays this far behind the last ping. What is then sent twice is dropped.
 */
export const OVERLAP_SECS = 30

export interface Presence {
  onScreen: boolean
  /** Since the page was last shown or hidden, whichever it is now. */
  changedSecsAgo: number
  /** Since somebody last touched it; null when nobody has. Ignored while hidden. */
  usedSecsAgo: number | null
}

/** Whether to hold the connection, and for how long if nothing else happens. */
export function liveConnection({ onScreen, changedSecsAgo, usedSecsAgo }: Presence): {
  connect: boolean
  closesInSecs: number | null
} {
  const left = onScreen
    ? UNTOUCHED_CLOSE_SECS - Math.min(changedSecsAgo, usedSecsAgo ?? Infinity)
    : HIDDEN_CLOSE_SECS - changedSecsAgo
  return left > 0 ? { connect: true, closesInSecs: left } : { connect: false, closesInSecs: null }
}

/** Where to ask from, and whether that is further back than the server can replay. */
export function liveResume({ lastPingMs, nowMs }: { lastPingMs: number | null; nowMs: number }): {
  sinceMs: number | null
  readEverything: boolean
} {
  if (lastPingMs === null) return { sinceMs: null, readEverything: false }
  const sinceMs = lastPingMs - OVERLAP_SECS * 1000
  return { sinceMs, readEverything: nowMs - sinceMs > REPLAY_SECS * 1000 }
}
