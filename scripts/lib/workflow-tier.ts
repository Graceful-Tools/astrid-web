/**
 * Which `.github/` changes the ship bot may land by itself, and which wait for a person's tap in
 * Astrid (ADEV-552; Jon, 2026-12-05: "no GitHub visits", without being in the loop for every workflow file).
 *
 * A workflow file is only uniquely dangerous in a few places: what its token may do
 * (`permissions:`), which secrets and environments it reaches, what starts it (triggers), which
 * third-party code it runs (`uses:`) and where it runs (`runs-on:`). Everything else in the YAML
 * (step order, flags, timeouts, script arguments) is as risky as ordinary code, which already lands
 * once its checks pass. So this reads the PR's changed LINES, not just its paths:
 *
 * - **auto**: no changed line touches those declarations, and no guard file changed. The ordinary
 *   gates still apply, including the second-agent security review (`.github/` is a sensitive path).
 * - **person**: anything else. The board owner's "1 — Land it" on the merge card lands it.
 *
 * Fails closed: a file whose patch GitHub did not return (too large, binary), or a rename, is a
 * person's call. Pure, so it is tested without a network (tests/scripts/workflow-tier.test.ts).
 */

/** A PR file as `GET /repos/{repo}/pulls/{n}/files` reports it. */
export interface PullRequestPatch {
  path: string
  /** added | removed | modified | renamed | copied | changed | unchanged */
  status?: string
  /** The unified diff hunk. GitHub omits it for large or binary files. */
  patch?: string | null
}

/**
 * Files whose every change is a person's call: the ship bot, the production deploy, the review
 * that vouches for agent PRs, the code owners, and this rule itself.
 */
export const WORKFLOW_GUARD_PATHS = [
  '.github/workflows/agent-ship.yml',
  '.github/workflows/production-deployment.yml',
  '.github/workflows/agent-security-review.yml',
  '.github/CODEOWNERS',
  'CODEOWNERS',
  'scripts/lib/workflow-tier.ts',
]

/** Paths under `.github/` that run code or grant access. The rest (docs, Dependabot config) is ordinary. */
function isExecutableGithubPath(path: string): boolean {
  return path.startsWith('.github/workflows/') || path.startsWith('.github/actions/')
}

/** Actions owners whose commit-pinned references may change without a person. */
const TRUSTED_ACTION_OWNERS = ['actions', 'github']

/**
 * A changed `uses:` line that is safe without a person: a local action, or a trusted owner's action
 * pinned to a full commit sha (what Dependabot's action bumps produce).
 */
function trustedUses(value: string): boolean {
  const ref = value.trim().replace(/^['"]|['"]$/g, '').replace(/\s+#.*$/, '').trim()
  if (ref.startsWith('./')) return true
  const match = /^([\w.-]+)\/[\w./-]+@([0-9a-f]{40})$/.exec(ref)
  return Boolean(match && TRUSTED_ACTION_OWNERS.includes(match[1]))
}

/** One rule over a changed line: the reason it needs a person, or null. */
const LINE_RULES: Array<{ test: RegExp; why: string }> = [
  { test: /^\s*permissions\s*:/, why: 'changes token permissions' },
  { test: /^\s*permission-[\w-]+\s*:/, why: 'changes an app token\'s permissions' },
  { test: /^\s*-?\s*(actions|attestations|checks|contents|deployments|discussions|id-token|issues|models|packages|pages|pull-requests|repository-projects|security-events|statuses|workflows)\s*:\s*(read|write|none)\s*(#.*)?$/, why: 'changes token permissions' },
  { test: /\bsecrets\s*[.:[]/, why: 'changes which secrets a job reads' },
  { test: /^\s*environment\s*:/, why: 'changes a job\'s environment' },
  { test: /^\s*-?\s*(on|pull_request_target|pull_request|push|workflow_run|workflow_call|workflow_dispatch|repository_dispatch|issue_comment|issues|schedule|merge_group|discussion|discussion_comment|release|deployment|deployment_status|check_run|check_suite|status|fork|watch|create|delete)\s*:/, why: 'changes what starts a workflow' },
  { test: /^\s*runs-on\s*:/, why: 'changes where a job runs' },
  { test: /\bgithub\.token\b|\bGITHUB_TOKEN\b/, why: 'changes how the job token is used' },
  { test: /^\s*persist-credentials\s*:/, why: 'changes whether checkout keeps its token' },
  { test: /^\s*(ref|repository)\s*:.*github\.(event|head_ref)/, why: 'checks out a ref the event names' },
  { test: /^\s*private-key\s*:|^\s*app-id\s*:|^\s*client-id\s*:/, why: 'changes which app a token is minted from' },
]

/** The added and removed lines of a unified diff, without their +/- marker. */
function changedLines(patch: string): Array<{ added: boolean; text: string }> {
  return patch
    .split('\n')
    .filter(line => (line.startsWith('+') || line.startsWith('-')) && !line.startsWith('+++') && !line.startsWith('---'))
    .map(line => ({ added: line.startsWith('+'), text: line.slice(1) }))
}

/** Why this one file's change needs a person, or null when the ship bot may land it. */
export function workflowFileRisk(file: PullRequestPatch): string | null {
  if (WORKFLOW_GUARD_PATHS.includes(file.path)) return 'is a guard file'
  if (!file.path.startsWith('.github/')) return null
  if (!isExecutableGithubPath(file.path)) return null
  if (file.status === 'renamed' || file.status === 'copied') return `was ${file.status}`
  if (typeof file.patch !== 'string') return 'its diff was not returned, so nobody has read it'
  for (const { added, text } of changedLines(file.patch)) {
    const uses = /^\s*-?\s*uses\s*:\s*(.+)$/.exec(text)
    if (uses) {
      // Removing an action reference narrows what runs; adding one must be local or a pinned trusted action.
      if (added && !trustedUses(uses[1])) return 'adds an action that is not a pinned actions/* or github/* commit'
      continue
    }
    const rule = LINE_RULES.find(r => r.test.test(text))
    if (rule) return rule.why
  }
  return null
}

/**
 * The person-tier verdicts for a PR's `.github/` (and guard) files: one `path: reason` each, empty
 * when the ship bot may land every one of them. `files` is the PR's path list; a path in it with no
 * patch entry fails closed.
 */
export function workflowTierHolds(files: Array<{ path: string }>, patches: PullRequestPatch[]): string[] {
  const byPath = new Map(patches.map(p => [p.path, p]))
  const holds: string[] = []
  for (const { path } of files) {
    if (!path.startsWith('.github/') && !WORKFLOW_GUARD_PATHS.includes(path)) continue
    const why = workflowFileRisk(byPath.get(path) ?? { path, status: 'modified', patch: null })
    if (why) holds.push(`${path} ${why}`)
  }
  return holds
}
