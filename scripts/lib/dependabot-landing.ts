/**
 * ADEV-482: Dependabot PRs in the sibling repos (astrid-ios, astrid-windows, astrid-core) land
 * from the web ship bot, so Jon never merges one on GitHub.
 *
 * Web has `dependabot-auto-merge.yml`, but the sibling repos have auto-merge switched off and no
 * such workflow, so on 2026-11-29 Jon was handed windows#36 and #29 to merge. The ship bot already
 * holds an Agent CI app token, so it lands them instead:
 *
 * - **land**: a minor or patch update, no `.github/` change, every check passed, merge state CLEAN.
 * - **person**: a major update, a 0.x minor (semver treats 0.x minors as breaking: uniffi 0.32 →
 *   0.33), a workflow change, or a version the bot cannot read. Green, but a person decides.
 *   The bot files a board task and posts the Astrid merge card; Jon's "1 — Land it" lands it.
 * - **fix**: a check failed. The bot files a Ready task so an agent repairs or closes it.
 * - **wait**: checks are still running, or GitHub has not computed mergeability yet.
 *
 * astrid-web runs through here too (ADEV-813), for what its auto-merge workflow does not land; see
 * `dependabotVerdictFor`.
 *
 * Every PR the bot cannot land by itself gets ONE board task, found again by its title prefix
 * (`dependabotTaskTitle`), and completed when the PR merges or closes.
 */

export const DEPENDABOT_LOGINS = new Set(['app/dependabot', 'dependabot[bot]', 'dependabot'])

export interface DependabotPullRequest {
  number: number
  title: string
  body?: string | null
  headRefName: string
  headRefOid?: string | null
  baseRefName?: string
  isDraft?: boolean
  isCrossRepository?: boolean
  mergeStateStatus?: string
  author?: { login?: string | null } | null
  files?: Array<{ path: string }>
  checks?: Array<{ name: string; bucket: string }>
}

export type BumpKind = 'major' | 'minor' | 'patch' | 'unknown'

export interface Bump {
  dependency: string
  from: string
  to: string
  kind: BumpKind
}

const VERSION = /^v?(\d+(?:\.\d+)*)/

/**
 * The kind of one version change, by the first numeric component that differs: the first is
 * major, the second minor, any later one patch (NuGet's four-part 10.0.26100.4654 included).
 * Leading zeros shift it up, as semver says: 0.32 → 0.33 may break, so it counts as major.
 */
export function bumpKind(from: string, to: string): BumpKind {
  const a = VERSION.exec(from.trim())?.[1].split('.').map(Number)
  const b = VERSION.exec(to.trim())?.[1].split('.').map(Number)
  if (!a || !b) return 'unknown'
  const length = Math.max(a.length, b.length)
  const at = (parts: number[], index: number) => parts[index] ?? 0
  const differs = Array.from({ length }, (_, index) => index).find(index => at(a, index) !== at(b, index))
  if (differs === undefined) return 'unknown'
  // Each leading zero component makes the next one carry the breaking-change meaning.
  let leadingZeros = 0
  while (leadingZeros < differs && at(a, leadingZeros) === 0) leadingZeros++
  const effective = differs - leadingZeros
  return effective === 0 ? 'major' : effective === 1 ? 'minor' : 'patch'
}

/**
 * Every version change Dependabot names in its title or summary lines (before the release notes),
 * one per dependency: "Bump uniffi from 0.32.2 to 0.33.0", "Updated [Microsoft.WindowsAppSDK](…)
 * from 2.6.5 to 2.7.0." Release notes are skipped: their prose says "updated … from … to" too.
 */
export function parseBumps(pr: Pick<DependabotPullRequest, 'title' | 'body'>): Bump[] {
  const summary = (pr.body ?? '').split(/<details>/i)[0]
  const lines = [pr.title, ...summary.split('\n')].map(line => line.trim())
    .filter(line => /^(?:Bumps?|Updates?|Updated)\s/i.test(line))
  const pattern = /^(?:Bumps?|Updates?|Updated)\s+(?:\[([^\]]+)\]\([^)]*\)|`([^`]+)`|([\w@./:+-]+))\s+from\s+`?(v?\d[\w.+-]*?)`?\s+to\s+`?(v?\d[\w.+-]*?)`?(?:[.,;]?\s|[.,;]?$)/i
  const seen = new Map<string, Bump>()
  for (const line of lines) {
    const match = pattern.exec(line)
    if (!match) continue
    const dependency = match[1] ?? match[2] ?? match[3]
    const [from, to] = [match[4], match[5]]
    const key = `${dependency}@${from}→${to}`
    if (!seen.has(key)) seen.set(key, { dependency, from, to, kind: bumpKind(from, to) })
  }
  return [...seen.values()]
}

export type DependabotVerdict =
  | { action: 'land' }
  | { action: 'person'; why: string }
  | { action: 'fix'; why: string }
  | { action: 'wait'; why: string }
  | { action: 'ignore'; why: string }

/** What the ship bot does with one open PR in a sibling repo. */
export function dependabotVerdict(pr: DependabotPullRequest): DependabotVerdict {
  const login = pr.author?.login ?? ''
  if (!DEPENDABOT_LOGINS.has(login) || !pr.headRefName.startsWith('dependabot/')) {
    return { action: 'ignore', why: 'not a Dependabot PR' }
  }
  if (pr.baseRefName !== 'main' || pr.isCrossRepository || pr.isDraft) {
    return { action: 'ignore', why: 'not a same-repo PR into main' }
  }
  if (!/^[0-9a-f]{40}$/.test(pr.headRefOid ?? '')) return { action: 'wait', why: 'its head commit was not read' }

  const checks = pr.checks ?? []
  const failing = checks.filter(check => check.bucket === 'fail' || check.bucket === 'cancel')
  if (failing.length) return { action: 'fix', why: `failing: ${failing.map(check => check.name).join(', ')}` }
  if (checks.length === 0) return { action: 'wait', why: 'no checks have reported yet' }
  if (checks.some(check => check.bucket === 'pending')) return { action: 'wait', why: 'checks are still running' }
  if (!checks.some(check => check.bucket === 'pass')) return { action: 'wait', why: 'no check has passed' }
  const odd = checks.filter(check => check.bucket !== 'pass' && check.bucket !== 'skipping')
  if (odd.length) return { action: 'wait', why: `unrecognised check state: ${odd.map(check => `${check.name}=${check.bucket}`).join(', ')}` }

  const files = pr.files ?? []
  const reasons: string[] = []
  if (files.length === 0 || files.length >= 100) reasons.push('its changed files could not all be read')
  if (changesWorkflow(pr)) reasons.push('it changes a workflow under .github/')
  const bumps = parseBumps(pr)
  if (bumps.length === 0) reasons.push('the bot could not read its version change')
  for (const bump of bumps) {
    if (bump.kind === 'major') reasons.push(`${bump.dependency} ${bump.from} → ${bump.to} is a major update`)
    else if (bump.kind === 'unknown') reasons.push(`${bump.dependency} ${bump.from} → ${bump.to} is not a version the bot can compare`)
  }
  if (reasons.length) return { action: 'person', why: reasons.join('; ') }

  if (pr.mergeStateStatus !== 'CLEAN') {
    return pr.mergeStateStatus === 'DIRTY'
      ? { action: 'fix', why: 'it conflicts with main' }
      : { action: 'wait', why: `merge state ${pr.mergeStateStatus ?? 'unknown'}` }
  }
  return { action: 'land' }
}

/**
 * ADEV-813: repos whose own `dependabot-auto-merge.yml` merges green minor/patch updates. The
 * ship bot leaves those to it, so the two never race on one PR, and takes only what that workflow
 * never lands: majors, 0.x minors, workflow changes (the built-in token cannot merge `.github/`)
 * and red updates. Before this, web majors and Actions bumps had no path at all (#1261, #1263,
 * #1264 sat green from 2026-12-07).
 */
export const AUTO_MERGED_REPOS = new Set(['Graceful-Tools/astrid-web'])

/** `dependabotVerdict`, minus what the repo's own auto-merge workflow already lands. */
export function dependabotVerdictFor(repo: string, pr: DependabotPullRequest): DependabotVerdict {
  const verdict = dependabotVerdict(pr)
  if (verdict.action === 'land' && AUTO_MERGED_REPOS.has(repo)) {
    return { action: 'ignore', why: 'dependabot-auto-merge.yml lands it' }
  }
  return verdict
}

function changesWorkflow(pr: Pick<DependabotPullRequest, 'files'>): boolean {
  return (pr.files ?? []).some(file => file.path.startsWith('.github/'))
}

/**
 * ADEV-813: which token the `gh` calls for `repo` use, or null when the run holds none that can.
 * astrid-web is the ship run's own repo: the job token (`GH_TOKEN`) reads and merges there, but
 * only the workflow lander token may merge a `.github/` change. The sibling repos use the sibling
 * token, which is not minted for astrid-web. Pass `pr` to ask for the token that merges it.
 */
export function dependabotGhToken(
  repo: string,
  env: Record<string, string | undefined>,
  pr?: Pick<DependabotPullRequest, 'files'>,
): string | null {
  if (repo === 'Graceful-Tools/astrid-web') {
    return (pr && changesWorkflow(pr) ? env.ASTRID_LANDER_GH_TOKEN : env.GH_TOKEN) || null
  }
  return env.ASTRID_SIBLING_GH_TOKEN || null
}

/** The title prefix that finds a PR's board task again. `repo` is `owner/name`. */
export function dependabotTaskKey(repo: string, number: number): string {
  return `[dependabot] ${repo.split('/').pop()}#${number}:`
}

export function dependabotTaskTitle(repo: string, pr: Pick<DependabotPullRequest, 'number' | 'title'>): string {
  return `${dependabotTaskKey(repo, pr.number)} ${pr.title}`.slice(0, 250)
}

/** Which open board task, if any, belongs to this PR. */
export function findDependabotTask<T extends { title: string; completed?: boolean }>(
  tasks: T[],
  repo: string,
  number: number,
): T | null {
  const key = dependabotTaskKey(repo, number)
  return tasks.find(task => !task.completed && task.title.startsWith(key)) ?? null
}

/** The task ids (repo + number) that board tasks name, for completing tasks whose PR has gone. */
export function dependabotTaskRef(title: string): { repoName: string; number: number } | null {
  const match = /^\[dependabot\] ([\w.-]+)#(\d+):/.exec(title)
  return match ? { repoName: match[1], number: Number(match[2]) } : null
}

export function dependabotTaskDescription(input: {
  repo: string
  pr: Pick<DependabotPullRequest, 'number' | 'title'>
  url: string
  verdict: Extract<DependabotVerdict, { action: 'person' | 'fix' }>
}): string {
  const { repo, pr, url, verdict } = input
  const head = `Dependabot opened [${repo}#${pr.number}](${url}): ${pr.title}.`
  if (verdict.action === 'fix') {
    return [
      head,
      '',
      `The ship bot cannot land it: ${verdict.why}.`,
      '',
      '**Done when:** the PR is green (push a fix to its branch) or closed because the update is not wanted.',
      'Once a minor or patch update is green, the ship bot lands it and completes this task; a major one gets a card for Jon.',
    ].join('\n')
  }
  return [
    head,
    '',
    `It is green, but a person decides: ${verdict.why}.`,
    'Answer the card in the comments. The ship bot lands it at the commit the card names and completes this task.',
  ].join('\n')
}
