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

/**
 * ADEV-1420: pushing to a sibling repo. The cloud token covers CLOUD_PUSH_REPOS only
 * (`repositories:` in agent-run.yml), so a worker that claimed a Dependabot fix for astrid-windows
 * got a 403 at push and spent its run on a handback.
 */
export const SIBLING_PUSH_NEED = 'sibling-push'
const CLOUD_PUSH_REPOS = new Set(['astrid-web', 'astrid-core'])
/** A device with one of these runs under a person's own `gh` login, which reaches every repo. */
const DEVICE_CAPABILITIES = ['xcode', 'windows', 'android']

/** The PR a `[dependabot] <repo>#<n>: …` task title names (scripts/lib/dependabot-landing.ts writes it). */
export function dependabotTaskRef(title: string): { repoName: string; number: number } | null {
  const match = /^\[dependabot\] ([\w.-]+)#(\d+):/.exec(title)
  return match ? { repoName: match[1], number: Number(match[2]) } : null
}

function names(raw: string): string[] {
  return raw.split(/[\s,]+/).map(s => s.trim().toLowerCase()).filter(Boolean)
}

/**
 * The needs a task declares, as one set. Generalises the older markers, which keep working:
 * `[mac]` / `[needs-mac]` / a NEEDS-MAC comment → xcode, `[core]` or a mention of astrid-core → cargo,
 * `LONG-RUN` → long-run. A `[dependabot]` title for a repo the cloud cannot push to → sibling-push.
 * New: a `[needs:a,b]` title tag, or a `NEEDS: a, b` line in the description.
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
  const dependabot = dependabotTaskRef(title)
  if (dependabot && !CLOUD_PUSH_REPOS.has(dependabot.repoName)) needs.add(SIBLING_PUSH_NEED)
  if (LONG_RUN_LINE.test(description)) needs.add('long-run')
  const tag = NEEDS_TITLE_TAG.exec(title)
  if (tag) names(tag[1]).forEach(n => needs.add(n))
  const line = NEEDS_LINE.exec(description)
  if (line) names(line[1]).forEach(n => needs.add(n))
  return [...needs]
}

/**
 * Lower-cased capability set; `mac` implies `xcode`, the name the older markers used, and a
 * device's hardware implies `sibling-push`, so existing loops need not name it.
 */
export function normalizeCapabilities(capabilities: readonly string[] | null | undefined): Set<string> {
  const set = new Set((capabilities ?? []).flatMap(c => names(c)))
  if (set.has('mac')) set.add('xcode')
  if (DEVICE_CAPABILITIES.some(device => set.has(device))) set.add(SIBLING_PUSH_NEED)
  return set
}

/** The needs the caller lacks, in the order declared. Empty means the task is within reach. */
export function missingCapabilities(needs: readonly string[], capabilities: ReadonlySet<string>): string[] {
  return needs.filter(need => !capabilities.has(need))
}

/**
 * What a cloud run (`agent-run.yml`) can do: Node and the Rust toolchain. No Mac, Windows or
 * Android, which ADEV-726's skipped runs kept finding out one session at a time, and no push to
 * a repo other than web and core (ADEV-1420).
 */
export const CLOUD_CAPABILITIES: readonly string[] = ['node', 'cargo']
