/**
 * When an app that nobody is using lets its live connection go (ADEV-1428).
 *
 * A held-open stream is most of what the server costs, and a page nobody looks at needs none:
 * push and reminders do not use it, and coming back reconnects and catches up. The rule is meant
 * for every client; astrid-core takes it over with these numbers, and this file then goes.
 */

/** Hidden: another tab, a minimised window, a locked phone. */
export const HIDDEN_CLOSE_MS = 5 * 60_000
/** On screen but untouched. Much longer: somebody may be watching a board without touching it. */
export const UNTOUCHED_CLOSE_MS = 30 * 60_000

/** When to close, in ms since epoch. `hiddenSince` is null while the page shows. */
export function closesAt({ hiddenSince, lastUsedAt }: { hiddenSince: number | null; lastUsedAt: number }): number {
  const untouched = lastUsedAt + UNTOUCHED_CLOSE_MS
  return hiddenSince === null ? untouched : Math.min(hiddenSince + HIDDEN_CLOSE_MS, untouched)
}
