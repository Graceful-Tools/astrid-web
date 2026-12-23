/**
 * A task's declared needs and a caller's capabilities, as pure functions (ADEV-452, ADEV-726).
 *
 * Split out of lib/agent-queue-spill.ts, which imports prisma: the fleet heartbeat script
 * (scripts/lib/fleet-heartbeat.ts) must not touch the database but must judge work the same way
 * the agent queue does (ADEV-1166).
 */

const NEEDS_LINE = /^[ \t]*NEEDS[ \t]*:[ \t]*(.+?)[ \t]*$/im
const NEEDS_TITLE_TAG = /^\s*\[needs:([^\]]*)\]/i
const LONG_RUN_LINE = /^[ \t]*LONG-RUN[ \t]*(?::[ \t]*.*?)?[ \t]*$/im

function names(raw: string): string[] {
  return raw.split(/[\s,]+/).map(s => s.trim().toLowerCase()).filter(Boolean)
}

/**
 * The needs a task declares, as one set. Generalises the older markers, which keep working:
 * `[mac]` / `[needs-mac]` / a NEEDS-MAC comment → xcode, `[core]` or a mention of astrid-core → cargo,
 * `LONG-RUN` → long-run. New: a `[needs:a,b]` title tag, or a `NEEDS: a, b` line in the description.
 * A task that declares nothing needs nothing: it runs anywhere its repo's toolchain exists.
 */
export function parseTaskNeeds(
  task: { title?: string | null; description?: string | null },
  needsMacComment = false
): string[] {
  const title = task.title ?? ''
  const description = task.description ?? ''
  const needs = new Set<string>()
  if (/^\s*\[(?:needs-)?mac\]/i.test(title) || needsMacComment) needs.add('xcode')
  if (/^\s*\[core\]/i.test(title) || /\bastrid-core\b/i.test(title)) needs.add('cargo')
  if (LONG_RUN_LINE.test(description)) needs.add('long-run')
  const tag = NEEDS_TITLE_TAG.exec(title)
  if (tag) names(tag[1]).forEach(n => needs.add(n))
  const line = NEEDS_LINE.exec(description)
  if (line) names(line[1]).forEach(n => needs.add(n))
  return [...needs]
}

/** Lower-cased capability set; `mac` implies `xcode`, the name the older markers used. */
export function normalizeCapabilities(capabilities: readonly string[] | null | undefined): Set<string> {
  const set = new Set((capabilities ?? []).flatMap(c => names(c)))
  if (set.has('mac')) set.add('xcode')
  return set
}

/** The needs the caller lacks, in the order declared. Empty means the task is within reach. */
export function missingCapabilities(needs: readonly string[], capabilities: ReadonlySet<string>): string[] {
  return needs.filter(need => !capabilities.has(need))
}

/**
 * What a cloud run (`agent-run.yml`) can do: Node and the Rust toolchain. No Mac, Windows or
 * Android, which ADEV-726's skipped runs kept finding out one session at a time.
 */
export const CLOUD_CAPABILITIES: readonly string[] = ['node', 'cargo']
