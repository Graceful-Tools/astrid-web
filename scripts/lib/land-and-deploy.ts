import { agentBranchTaskId } from './cloud-handoff'
import { findDestructiveStatements } from './destructive-migrations'
import {
  mayAgent,
  type MigrationKind,
  type OrchestrationAction,
  type OrchestrationPolicy,
} from '@/lib/orchestration-policy'
import { guardrailViolations, type ProjectGuardrail } from '@/lib/goals-guardrails'
import type { AutonomyField } from '@/lib/orchestration-autonomy'
import orchestrationFixture from '@/packages/astrid-rules/fixtures/orchestration.json'
/**
 * The decisions behind `scripts/land-and-deploy.ts` (AWTD-1250).
 *
 * Jon, 2026-10-13: *"Interactive sessions and automatic can deploy with clean
 * tests and monitor to make sure it works. Don't block on me."* An interactive
 * `/fixall` can run `gh` and does this itself. A scheduled `claude -p` session
 * cannot — `gh` is denied inside it — so the runner lands and deploys after the
 * run, the same arrangement that opens the PRs (`scripts/open-fixall-prs.ts`).
 *
 * Everything that decides whether production changes lives here, as pure
 * functions over already-fetched data, so it can be tested without a network,
 * a git checkout, or a deploy. The executable is the shell around it.
 */

/** A pull request as `gh pr list --json` reports it, plus its checks. */
export interface PullRequestSummary {
  headRefOid?: string
  /** Revalidated against the current Astrid handoff, not merely a PR body. */
  cloudHandoffValid?: boolean
  /** The handoff's AWAITING-DEPLOY marker is current: no release, redo claim or rework since (ADEV-200). */
  handoffCurrent?: boolean
  /** The board task an agent branch names, read with the handoff check (ADEV-200). */
  handoffTask?: { id: string; identifier?: string | null; assigneeEmail?: string | null }
  number: number
  headRefName: string
  title?: string
  body?: string
  isDraft?: boolean
  mergeable?: string
  mergeStateStatus?: string
  /** `gh pr checks --json name,bucket`: pass | fail | pending | skipping | cancel. */
  checks?: Array<{ name: string; bucket: string }>
  /** `gh pr list --json files`: the paths the PR changes (gh reports at most 100). */
  files?: Array<{ path: string }>
}

/**
 * Paths an agent PR may not land by itself, in three tiers (ADEV-42, ADEV-372).
 *
 * - **workflow** — `.github/` holds the workflows (CI, the production deploy, this ship bot) and
 *   the composite actions they run. A person runs `--reviewed`.
 * - **sensitive** — the ship and deploy scripts, migrations and schema, auth and permissions.
 *   Lands only once the `agent-security-review` check (a second agent, read-only) has run on the
 *   head SHA; `landablePullRequests` then still needs every check to pass.
 * - **ordinary** — everything else. `package-lock.json` alone is the Socket gate's.
 */
export type PathTier = 'workflow' | 'sensitive' | 'ordinary'

const WORKFLOW_PREFIXES = ['.github/']
const SENSITIVE_PATTERNS = [
  /^scripts\/(lib\/)?land-and-deploy/,
  /^scripts\/check-destructive-migrations/,
  /^scripts\/lib\/(destructive-migrations|cloud-handoff)\.ts$/,
  /^scripts\/deploy-preview\.sh$/,
  /^prisma\/migrations\//,
  /^prisma\/schema\.prisma$/,
  /^middleware/,
  /^lib\/api-auth/,
  /^lib\/list-permissions\.ts$/,
  /^app\/api\/auth\//,
  /^app\/api\/v1\/oauth\//,
  // The file list carries no diff, so any package.json change counts: its `scripts` run in CI.
  /^package\.json$/,
]
/** The check name `.github/workflows/agent-security-review.yml` posts. */
export const SECURITY_REVIEW_CHECK = 'agent-security-review'
/** `gh pr list --json files` stops at 100 paths; at the cap the rest are unseen. */
const GH_FILES_CAP = 100

export function pathTier(path: string): PathTier {
  if (WORKFLOW_PREFIXES.some(prefix => path.startsWith(prefix))) return 'workflow'
  return SENSITIVE_PATTERNS.some(pattern => pattern.test(path)) ? 'sensitive' : 'ordinary'
}

/** The unseen-files hold, which no review lifts: a reviewer can only vouch for files gh listed. */
function unseenFilesHold(files: Array<{ path: string }> | undefined): string | null {
  if (!files) return 'changed files were not read — a human merges this one'
  if (files.length >= GH_FILES_CAP) return `${files.length}+ changed files; gh lists only ${GH_FILES_CAP}, so a human merges this one`
  return null
}

/** Why a workflow change keeps this PR from landing without a person, or null. */
export function workflowPathHold(files: Array<{ path: string }> | undefined): string | null {
  const unseen = unseenFilesHold(files)
  if (unseen) return unseen
  const hit = (files ?? []).map(file => file.path).filter(path => pathTier(path) === 'workflow')
  return hit.length ? `changes ${hit.join(', ')} — a human reviews workflow changes` : null
}

/** Why a sensitive change waits for the second-agent review, or null once that check exists. */
export function sensitivePathHold(
  files: Array<{ path: string }> | undefined,
  checks: Array<{ name: string }> = [],
): string | null {
  const hit = (files ?? []).map(file => file.path).filter(path => pathTier(path) === 'sensitive')
  if (!hit.length || checks.some(check => check.name === SECURITY_REVIEW_CHECK)) return null
  return `changes ${hit.join(', ')} — waits for the ${SECURITY_REVIEW_CHECK} check on this commit`
}

/** Why this PR's changed files keep it from landing without a person or a review, or null. */
export function protectedPathHold(
  files: Array<{ path: string }> | undefined,
  checks: Array<{ name: string }> = [],
): string | null {
  return workflowPathHold(files) ?? sensitivePathHold(files, checks)
}

/**
 * The line `scripts/open-fixall-prs.ts` writes into a PR once it has verified the board handoff.
 *
 * A record, not a permission (ADEV-372): anyone can type this string into a PR body, so
 * `landablePullRequests` no longer reads it. Eligibility is an `agent/` branch whose
 * AWAITING-DEPLOY handoff on the Astrid board is current (`cloudHandoffValid`).
 */
export const RUNNER_PR_MARKER = 'scripts/open-fixall-prs.ts'

export interface LandDecision {
  land: PullRequestSummary[]
  skipped: Array<{ number: number; why: string }>
}

/** Buckets that are not a failure and not a wait. */
const BENIGN_BUCKETS = new Set(['pass', 'skipping', 'neutral'])

/**
 * Does this branch carry a task id?
 *
 * The gate that keeps this script to the loop's OWN work. Ten Dependabot major
 * bumps and a dozen human branches are open on this repo at any time; none of
 * them is this script's business, and a merge of one would be an agent landing
 * a change nobody asked it to land. Matched the same way
 * `branchesForCompletedTask` matches, whole id only, so `awtd-12` is not
 * `awtd-125`.
 */
export function carriesTaskId(branch: string): boolean {
  // An agent branch may name any board's id (AGENT_BRANCH); it lands only with a valid
  // cloud handoff, which checks that id against the task on this board.
  return agentBranchTaskId(branch) !== null || /(^|[^0-9a-z])awtd-(\d+)([^0-9]|$)/i.test(branch)
}

/** The task ids a branch names, uppercased, in the order they appear — an agent branch's own id first. */
export function taskIdsInBranch(branch: string): string[] {
  const agentId = agentBranchTaskId(branch)
  const awtd = [...branch.matchAll(/awtd-(\d+)/gi)].map(match => `AWTD-${match[1]}`)
  return agentId ? [agentId, ...awtd.filter(id => id !== agentId)] : awtd
}

/**
 * Which open PRs may be landed without a human.
 *
 * Deliberately strict, and every clause has a reason:
 *
 * - **a task id in the branch** — only the loop's own work (above).
 * - **not a draft** — a draft is an explicit "not yet".
 * - **MERGEABLE / CLEAN** — `DIRTY` means conflicts, and `BEHIND` or `BLOCKED`
 *   means a required check or review has not been satisfied. Landing either
 *   would be forcing something GitHub is holding back.
 * - **every check benign, at least one passing** — `pending` is the common case
 *   for a PR the runner opened minutes ago, and it is a *wait*, not a refusal:
 *   the next tick lands it. An empty check list is NOT green; it is a PR whose
 *   CI has not reported at all, which is how a red gate goes unnoticed.
 */
export function landablePullRequests(
  prs: PullRequestSummary[],
  options: { requireRunnerMarker?: boolean; only?: number[]; reviewed?: boolean } = {},
): LandDecision {
  // ADEV-372: was the PR-body marker, which anyone can type. Now: only agent branches land
  // unattended (and they need a valid board handoff, below); a hand-opened branch needs the flag.
  const requireHandoff = options.requireRunnerMarker ?? true
  // `only` exists because of a real mis-land. Running with `--max-land 1` to
  // land one specific PR landed a DIFFERENT one: the cap takes the first
  // LANDABLE pr, and the intended PR happened to have a pending preview build,
  // so a green PR from another task was chosen instead and deployed. A cap
  // bounds how much ships; it does not express which. This does.
  const only = options.only?.length ? new Set(options.only) : null
  const land: PullRequestSummary[] = []
  const skipped: Array<{ number: number; why: string }> = []

  for (const pr of prs) {
    const checks = pr.checks ?? []
    const failing = checks.filter(check => check.bucket === 'fail' || check.bucket === 'cancel')
    const pending = checks.filter(check => check.bucket === 'pending')
    const passing = checks.filter(check => check.bucket === 'pass')
    const workflowHold = workflowPathHold(pr.files)
    const sensitiveHold = sensitivePathHold(pr.files, checks)

    if (only && !only.has(pr.number)) {
      skipped.push({ number: pr.number, why: 'not named by --pr' })
    } else if (!carriesTaskId(pr.headRefName)) {
      skipped.push({ number: pr.number, why: `not the loop's work (${pr.headRefName})` })
    } else if (requireHandoff && !pr.headRefName.startsWith('agent/')) {
      skipped.push({ number: pr.number, why: 'not an agent handoff — a human merges this one' })
    } else if (pr.headRefName.startsWith('agent/') && pr.cloudHandoffValid !== true) {
      skipped.push({ number: pr.number, why: 'cloud handoff is absent, stale, or no longer eligible on the Astrid board' })
    } else if (workflowHold && !(only && options.reviewed && !unseenFilesHold(pr.files))) {
      // ADEV-325: `--reviewed --pr <n>` is a fixall session saying it read that PR's diff.
      // It lifts the workflow hold only for PRs named by `--pr`, never for unseen files.
      skipped.push({ number: pr.number, why: workflowHold })
    } else if (sensitiveHold) {
      // ADEV-372: `--reviewed` never lifts this one; the second-agent review does.
      skipped.push({ number: pr.number, why: sensitiveHold })
    } else if (pr.isDraft) {
      skipped.push({ number: pr.number, why: 'draft' })
    } else if (pr.mergeable === 'UNKNOWN') {
      // GitHub computes mergeability lazily; the first query after a push
      // answers UNKNOWN and a later one answers properly. Treating it as a
      // refusal would permanently hold back a perfectly mergeable PR.
      skipped.push({
        number: pr.number,
        why: 'mergeability not computed yet — the next tick can land it',
      })
    } else if (pr.mergeable && pr.mergeable !== 'MERGEABLE') {
      skipped.push({ number: pr.number, why: `not mergeable (${pr.mergeable})` })
    } else if (pr.mergeStateStatus && pr.mergeStateStatus !== 'CLEAN') {
      skipped.push({ number: pr.number, why: `merge state ${pr.mergeStateStatus}` })
    } else if (failing.length) {
      skipped.push({
        number: pr.number,
        why: `red: ${failing.map(check => check.name).join(', ')}`,
      })
    } else if (pending.length) {
      skipped.push({
        number: pr.number,
        why: `checks still running (${pending.length}) — the next tick can land it`,
      })
    } else if (!passing.length) {
      skipped.push({ number: pr.number, why: 'no check has reported yet' })
    } else if (checks.some(check => !BENIGN_BUCKETS.has(check.bucket))) {
      const odd = checks.filter(check => !BENIGN_BUCKETS.has(check.bucket))
      skipped.push({
        number: pr.number,
        why: `unrecognised check state: ${odd.map(c => `${c.name}=${c.bucket}`).join(', ')}`,
      })
    } else {
      land.push(pr)
    }
  }

  return { land, skipped }
}

/**
 * The held-back PRs that are waiting on CI rather than refused — ADEV-265.
 *
 * A run used to treat "checks still running" as "the next tick can land it". But the next tick
 * rarely came: GitHub fires agent-ship's schedule about every 6-9 hours, not every 30 minutes,
 * and the event the PR's CI raised on finishing could be cancelled in the concurrency queue. So
 * the run chains itself while any PR here is waiting, and these are the ones worth waiting for.
 *
 * `BLOCKED` counts only while a check is still running, which is GitHub blocking on a required
 * check. `BLOCKED` with every check finished waits on a person, and nothing here can help.
 */
export function waitingOnChecks(prs: PullRequestSummary[], skipped: LandDecision['skipped']): number[] {
  const byNumber = new Map(prs.map(pr => [pr.number, pr]))
  return skipped.filter(({ number, why }) => {
    const checks = byNumber.get(number)?.checks ?? []
    const running = checks.some(check => check.bucket === 'pending')
    const red = checks.some(check => check.bucket === 'fail' || check.bucket === 'cancel')
    if (why.startsWith('checks still running') || why.startsWith('mergeability not computed yet') ||
        why === 'no check has reported yet') return true
    return why === 'merge state BLOCKED' && running && !red
  }).map(({ number }) => number)
}

/**
 * Migration files waiting to be applied, from
 * `git diff --name-only origin/prod origin/main -- prisma/migrations/`.
 *
 * `origin/prod` is what production is serving — only a successful deploy moves
 * it (`scripts/advance-prod-branch.sh`) — so this diff is exactly "what the
 * next deploy would apply".
 *
 * WHY A DESTRUCTIVE ONE IS A STOP AND NOT A WARNING. `database-migration` runs
 * BEFORE `deploy-production` and does not depend on it, so a `DROP` lands while
 * the code that stops reading the dropped thing is still pending. On 2026-09-18
 * four TaskList columns dropped, the deploy hung and was cancelled, and the old
 * build 500'd on every list read — a DROP cannot be undone by redeploying. No
 * amount of green tests makes that reversible, which is why "all tests green"
 * does not license it. Additive migrations ship (AWTD-1680): see
 * `migrationHold`.
 */
export function pendingMigrations(diffOutput: string): string[] {
  const dirs = new Set<string>()
  for (const line of diffOutput.split('\n')) {
    const path = line.trim()
    if (!path) continue
    const match = /^prisma\/migrations\/([^/]+)\//.exec(path)
    if (match && match[1] !== 'migration_lock.toml') dirs.add(match[1])
  }
  return [...dirs].sort()
}

/**
 * Did the merge land, despite `gh pr merge` exiting non-zero?
 *
 * Learned the hard way on 2026-10-13, on this script's own first real run.
 * `gh pr merge --delete-branch` merges server-side and THEN does local git
 * work to tidy the branch up — and the local half failed on a dirty tree:
 *
 *   failed to run git: error: Your local changes to the following files would
 *   be overwritten by checkout: scripts/land-and-deploy.ts
 *
 * So the exit code said failure about a PR that was already merged, and the
 * script reported "could not land #419" while the deploy it then dispatched
 * shipped exactly that merge. Unattended, that is the worst shape of wrong: a
 * deploy goes out and the list chat says nothing landed.
 *
 * The exit code is therefore not the answer — GitHub is. Ask it.
 */
export function landedDespiteError(stateAfterAttempt: string | undefined): boolean {
  return stateAfterAttempt === 'MERGED'
}

export type DeployVerdict =
  | { deploy: true }
  | { deploy: false; code: number; reason: string; approval?: 'deploy' | 'migrate' }

/**
 * ADEV-20: the policy the runner falls back to when none is stored on Astrid's project or board, or
 * the policy endpoint cannot be read: the core fixture's `astridPolicy`, which is what
 * docs/FIXALL_WORKFLOW.md → Autonomy describes. A stored policy always wins over it.
 */
export function astridFallbackPolicy(): OrchestrationPolicy {
  const { autonomy, escalation } = orchestrationFixture.astridPolicy
  return {
    routing: { assignTo: null, agents: null },
    autonomy: autonomy as OrchestrationPolicy['autonomy'],
    escalation: escalation as OrchestrationPolicy['escalation'],
  }
}

/** The kind of the pending migrations: destructive if any is, or cannot be read; null when none. */
export function migrationKind(pending: PendingMigration[]): MigrationKind | null {
  if (!pending.length) return null
  return migrationHold(pending) ? 'destructive' : 'additive'
}

/**
 * Why the stored policy keeps this agent from doing `action` alone, or null when it may. Only the
 * answers `ask` and `never` hold; the question itself is the core's (`orchestrationMay`).
 */
export function policyHold(
  policy: OrchestrationPolicy,
  agent: string,
  action: OrchestrationAction,
  migration?: MigrationKind | null,
): string | null {
  const answer = mayAgent(policy, agent, action, migration)
  if (answer.decision === 'allowed') return null
  const what = action === 'migrate' ? `${migration ?? 'unclassified'} migration` : action
  return `the orchestration policy says ${answer.decision} for ${what} (${answer.reason}) — ${
    answer.decision === 'ask' ? 'a person approves it' : 'it is not for an agent'
  }`
}

/**
 * ADEV-182: why an enforced guardrail of the project blocks `fields`, or null when none does. A
 * violated guardrail holds the action whatever the policy otherwise allows, and names the guardrail
 * so the person reading the chat can fix the policy or the guardrail.
 */
export function guardrailHold(
  guardrails: ProjectGuardrail[] | undefined,
  policy: OrchestrationPolicy,
  fields: AutonomyField[],
): string | null {
  if (!guardrails?.length) return null
  const violated = guardrailViolations(guardrails, policy, fields)
  if (!violated.length) return null
  return `enforced guardrail violated — ${violated.map(v => `"${v.statement}" [${v.guardrailId}]: ${v.reason}`).join('; ')}`
}

export function automaticDeployHold(runs: Array<{ status: string; conclusion: string | null }>): string | null {
  if (runs.some(run => run.status !== 'completed')) return 'a deploy of this commit is already in progress'
  if (runs.some(run => run.conclusion === 'success')) return 'this commit already had a successful deploy; reconcile health rather than redeploying'
  if (runs.filter(run => ['failure', 'cancelled', 'timed_out'].includes(run.conclusion ?? '')).length >= 2) {
    return 'two deploy attempts failed for this commit; a human must investigate before another attempt'
  }
  return null
}

/** A pending migration and its SQL; `sql` is null when it could not be read. */
export interface PendingMigration {
  name: string
  sql: string | null
}

export const migrationSqlPath = (name: string) => `prisma/migrations/${name}/migration.sql`

/**
 * Why the pending migrations hold the deploy, or null when they may ship
 * (AWTD-1680).
 *
 * Jon, 2026-11-15: additive migrations — a new table, a nullable column, an
 * index — ship autonomously; only destructive or data-rewriting ones wait for
 * him. "Destructive" is exactly what the workflow's own
 * `check-destructive-migrations` step refuses without
 * `allow_destructive_migrations`, because both read
 * scripts/lib/destructive-migrations.ts. A migration whose SQL could not be read
 * holds too: a check that cannot establish safety must not report safety.
 */
export function migrationHold(pending: PendingMigration[]): string | null {
  const unreadable = pending.filter(migration => migration.sql === null)
  if (unreadable.length) {
    return `could not read the SQL of pending migration(s) ${unreadable
      .map(migration => migrationSqlPath(migration.name))
      .join(', ')}, so they cannot be shown to be additive — Jon's call`
  }
  const offences = pending.flatMap(migration =>
    findDestructiveStatements(migration.sql ?? '').map(statement => {
      const sql = statement.statement.length > 160 ? `${statement.statement.slice(0, 157)}...` : statement.statement
      return `${statement.kind} in ${migrationSqlPath(migration.name)}: \`${sql}\``
    }),
  )
  if (!offences.length) return null
  return `destructive pending migration — it applies during the deploy, before the new code is live: ${offences.join('; ')} — Jon's call`
}

/**
 * What an approval card for a held deploy says (AWTD-1694): exactly what will run, so the person
 * who taps Approve is approving this and nothing else. A migration is the only hold today, and
 * `migrate` dispatches with `allow_destructive_migrations=true`, so the card says what that asserts.
 */
export function migrationApprovalSummary(input: { sha: string; hold: string; pending: PendingMigration[] }): string {
  const lines = [
    `**Approval needed to deploy \`${input.sha.slice(0, 8)}\` with its pending migration(s).**`,
    '',
    `Held because: ${input.hold}`,
    '',
    `Pending: ${input.pending.map(migration => `\`${migrationSqlPath(migration.name)}\``).join(', ') || '(none listed)'}`,
    '',
    `Approve runs \`production-deployment.yml\` on \`main\` at exactly \`${input.sha}\` with \`allow_destructive_migrations=true\`. ` +
      'That states, on the record, that the code which stopped using whatever the migration drops or rewrites is already live ' +
      '(docs/CLI_OPERATIONS.md, a destructive migration takes two deploys). If it is not, decline. ' +
      'A newer commit on `main` makes the deploy refuse, and needs a new card.',
  ]
  return lines.join('\n')
}

/**
 * The last gate before production changes.
 *
 * Ordered by how expensive the mistake is, not by how likely: a destructive
 * migration that cannot be undone outranks a red gate that can simply be fixed, and both
 * outrank having nothing to ship.
 */
export function deployVerdict(input: {
  landedOrAlreadyOnMain: boolean
  pending: PendingMigration[]
  predeployGreen: boolean
  allowDestructive?: boolean
  /** ADEV-20: the stored policy and the agent asking. Absent, only the destructive-migration rule applies. */
  policy?: OrchestrationPolicy
  agent?: string
  /** ADEV-182: the project's guardrails; an enforced one the policy breaks holds the action. */
  guardrails?: ProjectGuardrail[]
}): DeployVerdict {
  if (input.allowDestructive) {
    // There is no code path that should set this. It exists so that if one is
    // ever added, it fails here rather than in production.
    return {
      deploy: false,
      code: 2,
      reason:
        'allow_destructive_migrations is never set by the loop — a human states, on the record, that the code is already live',
    }
  }
  const hold = migrationHold(input.pending)
  if (hold) return { deploy: false, code: 3, reason: hold }
  const { policy, agent = 'claude' } = input
  if (policy) {
    const fields: AutonomyField[] = ['deploy']
    if (input.pending.length) fields.push(migrationKind(input.pending) === 'destructive' ? 'migrateDestructive' : 'migrateAdditive')
    const guarded = guardrailHold(input.guardrails, policy, fields)
    if (guarded) return { deploy: false, code: 3, reason: guarded }
  }
  if (policy && input.pending.length) {
    const kind = migrationKind(input.pending)
    const migrate = policyHold(policy, agent, 'migrate', kind)
    if (migrate) {
      const ask = mayAgent(policy, agent, 'migrate', kind).mustAsk
      return { deploy: false, code: 3, reason: migrate, ...(ask ? { approval: 'migrate' as const } : {}) }
    }
  }
  // Before the gate, deliberately. A tick with nothing to ship does not run
  // predeploy at all, so `predeployGreen` is false for want of asking — and
  // reporting that as "the gate is red" would be a false alarm on every quiet
  // tick. The dry run said exactly that before this was reordered.
  if (!input.landedOrAlreadyOnMain) {
    return { deploy: false, code: 0, reason: 'nothing new to deploy' }
  }
  if (!input.predeployGreen) {
    return { deploy: false, code: 4, reason: 'predeploy is red on the merged main' }
  }
  if (policy) {
    const deploy = policyHold(policy, agent, 'deploy')
    if (deploy) {
      const ask = mayAgent(policy, agent, 'deploy').mustAsk
      return { deploy: false, code: 3, reason: deploy, ...(ask ? { approval: 'deploy' as const } : {}) }
    }
  }
  return { deploy: true }
}

/**
 * Did production end up serving the commit we deployed?
 *
 * The CLI's own exit code is not this answer. On 2026-09-18 the job reported
 * FAILED about a deploy that had gone out, and the health check — `needs:` that
 * job — was skipped on the one run where production was actually down. So the
 * question is asked of production, and a mismatch is a failure even when every
 * step above it was green.
 */
export function deployLanded(input: {
  expectedSha: string
  servingSha: string | null
}): { ok: boolean; reason?: string } {
  if (!input.servingSha) return { ok: false, reason: 'production did not report a commitSha' }
  if (!input.expectedSha) return { ok: false, reason: 'no expected sha to compare against' }
  // /api/health reports the full sha; compare on the shorter of the two so a
  // caller passing a short sha is not told production is wrong.
  const width = Math.min(input.expectedSha.length, input.servingSha.length, 40)
  if (input.expectedSha.slice(0, width) !== input.servingSha.slice(0, width)) {
    return {
      ok: false,
      reason: `production is serving ${input.servingSha.slice(0, 8)}, expected ${input.expectedSha.slice(0, 8)}`,
    }
  }
  return { ok: true }
}

/** A task a run finished and left incomplete with `AWAITING-DEPLOY: <sha>`. */
export interface AwaitingDeployTask {
  id: string
  identifier?: string | null
  /** The commit production has to serve. */
  sha: string
}

/**
 * Which awaiting-deploy tasks production now serves (AWTD-1278).
 *
 * Done means deployed, so a scheduled run leaves finished work incomplete and
 * this is what finishes it. The question goes to PRODUCTION — the sha
 * `/api/health` reports — not to "a deploy ran this tick": a deploy that failed
 * completes nothing, and a deploy dispatched by hand still counts. `contains`
 * is `git merge-base --is-ancestor <commit> <tip>`, so a later deploy carrying
 * the commit counts too.
 */
export function tasksProductionServes(input: {
  servingSha: string | null
  awaiting: AwaitingDeployTask[]
  contains: (commit: string, tip: string) => boolean
}): AwaitingDeployTask[] {
  const { servingSha } = input
  if (!servingSha) return []
  return input.awaiting.filter(task => input.contains(task.sha, servingSha))
}

/** The comment that completes one. It must not carry a marker line itself. */
export function deployedCompletionComment(input: { sha: string; servingSha: string }): string {
  return (
    `🚀 Deployed: production is serving \`${input.servingSha.slice(0, 8)}\`, which contains this ` +
    `task's commit \`${input.sha.slice(0, 8)}\`. Marked complete by the runner (scripts/land-and-deploy.ts).`
  )
}

/** The run news, for the list chat. One place, so the wording cannot drift. */
export interface DeployRunView {
  status: string
  conclusion: string | null
  jobs: Array<{ name: string; conclusion: string | null }>
}

export type DeployRunOutcome =
  | { state: 'running' }
  | { state: 'succeeded' }
  | { state: 'failed'; failed: string[] }

/**
 * What the dispatched production run says, read by `status` FIRST (ADEV-268). A queued or
 * in-progress run has an empty `conclusion`, and reading that as "not success" once
 * reported a deploy that went on to succeed as "FAILED — production is unchanged".
 */
export function deployRunOutcome(view: DeployRunView): DeployRunOutcome {
  if (view.status !== 'completed') return { state: 'running' }
  if (view.conclusion === 'success') return { state: 'succeeded' }
  const failed = view.jobs
    .filter(job => job.conclusion && !['success', 'skipped'].includes(job.conclusion))
    .map(job => job.name)
  return { state: 'failed', failed: failed.length ? failed : [`run ${view.conclusion}`] }
}

export function summary(input: {
  landed: number[]
  skipped: Array<{ number: number; why: string }>
  verdict: DeployVerdict
  sha?: string
  runUrl?: string
  verified?: boolean
  dryRun?: boolean
  deferred?: number[]
  /** Jobs that failed in the dispatched run, if it did not succeed. */
  runFailed?: string[]
  /** The dispatched run had not finished when this tick stopped watching (ADEV-268). */
  runStillRunning?: boolean
  /** Awaiting-deploy tasks marked complete because production serves them (AWTD-1278). */
  completedTasks?: string[]
  /** astrid-core PRs merged this tick, as `<repo>#<n>` (AWTD-1682). */
  coreLanded?: string[]
  /** Awaiting-merge tasks marked complete because their core PR merged (AWTD-1682). */
  coreCompleted?: string[]
  /** Core PRs held back, by `<repo>#<n>`. */
  coreSkipped?: Array<{ ref: string; why: string }>
}): string {
  const lines: string[] = []
  const verb = input.dryRun ? 'Would land' : 'Landed'
  const landed = input.landed.length
    ? `${verb} ${input.landed.map(n => `#${n}`).join(', ')}.`
    : 'Nothing was landable this tick.'

  if (input.verdict.deploy && input.dryRun) {
    // A dry run dispatches nothing, so production still serves what it did
    // (AWTD-1429). `verified` is set for a dry run only to keep it clean.
    lines.push(
      `**Scheduled /fixall (web) dry run: would deploy \`${(input.sha ?? '').slice(0, 8)}\`.** ${landed}`,
    )
  } else if (input.verdict.deploy && !input.verified && input.runStillRunning) {
    // Not a failure and not an outage: the run is still going (ADEV-268). The awaiting
    // tasks stay in Doing, and the next tick verifies production and completes them.
    lines.push(`**Scheduled /fixall (web): the deploy is still running.** ${landed}`)
    lines.push(
      `Dispatched \`${(input.sha ?? '').slice(0, 8)}\`${input.runUrl ? ` (${input.runUrl})` : ''}; ` +
        'the next tick checks what production serves.',
    )
  } else if (input.verdict.deploy && !input.verified && input.runFailed?.length) {
    // Nothing reached production: `deploy-production` needs quality-gates to
    // have passed, so a red gate means the deploy job never ran. Saying
    // "deployed and could not verify" here would describe an outage that is
    // not happening.
    lines.push(`**Scheduled /fixall (web): the deploy run FAILED — production is unchanged.** ${landed}`)
    lines.push(
      `Failed: ${input.runFailed.join(', ')}${input.runUrl ? ` (${input.runUrl})` : ''}. ` +
        'Production is still serving what it served before.',
    )
  } else if (input.verdict.deploy && input.verified) {
    lines.push(`**Scheduled /fixall (web) deployed to production.** ${landed}`)
    lines.push(
      `Production is serving \`${(input.sha ?? '').slice(0, 8)}\`${input.runUrl ? ` (${input.runUrl})` : ''}.`,
    )
  } else if (input.verdict.deploy) {
    lines.push(`**Scheduled /fixall (web) deployed, and could NOT verify it.** ${landed}`)
    lines.push(
      `Expected production to serve \`${(input.sha ?? '').slice(0, 8)}\`${input.runUrl ? ` (${input.runUrl})` : ''} — it does not. Check before trusting the site.`,
    )
  } else if (input.verdict.code === 0) {
    lines.push(`**Scheduled /fixall (web): nothing to deploy.** ${landed}`)
  } else {
    lines.push(`**Scheduled /fixall (web) did NOT deploy.** ${landed}`)
    lines.push(input.verdict.reason)
  }

  if (input.completedTasks?.length) {
    lines.push('')
    lines.push(
      `${input.dryRun ? 'Would mark' : 'Marked'} complete — production serves their work: ${input.completedTasks.join(', ')}.`,
    )
  }

  if (input.coreLanded?.length) {
    lines.push('')
    lines.push(`${verb} ${input.coreLanded.join(', ')} — astrid-core has no deploy, so merged is done.`)
  }
  if (input.coreCompleted?.length) {
    lines.push('')
    lines.push(
      `${input.dryRun ? 'Would mark' : 'Marked'} complete — their astrid-core PR merged: ${input.coreCompleted.join(', ')}.`,
    )
  }

  if (input.deferred?.length) {
    lines.push('')
    lines.push(
      `Also green and waiting: ${input.deferred.map(n => `#${n}`).join(', ')} — left for the next tick so one deploy stays reviewable.`,
    )
  }

  const held = input.skipped.filter(s => !/next tick|not the loop/.test(s.why))
  if (held.length) {
    lines.push('')
    lines.push('Held back:')
    for (const skip of held) lines.push(`- #${skip.number} — ${skip.why}`)
  }
  const coreHeld = (input.coreSkipped ?? []).filter(s => !/next tick|not an agent handoff/.test(s.why))
  if (coreHeld.length) {
    lines.push('')
    lines.push('Held back on astrid-core:')
    for (const skip of coreHeld) lines.push(`- ${skip.ref} — ${skip.why}`)
  }

  return lines.join('\n')
}

export interface GateStep {
  command: string
  args: string[]
  /** Directory the step runs in: the launching checkout or the throwaway worktree. */
  cwd: string
}

/**
 * ADEV-341: the `--gate` predeploy must judge the merged `origin/main`, not whatever the
 * launching checkout has out (a detached HEAD with an older `node_modules` read RED on a
 * green main). The plan checks the sha out in a throwaway worktree with its own `npm ci`;
 * the caller removes the worktree afterwards whatever the outcome.
 */
export function gatePlan(input: { repo: string; sha: string; worktree: string }): {
  setup: GateStep[]
  gate: GateStep
  cleanup: GateStep
} {
  const { repo, sha, worktree } = input
  return {
    setup: [
      { command: 'git', args: ['worktree', 'add', '--detach', worktree, sha], cwd: repo },
      { command: 'npm', args: ['ci'], cwd: worktree },
    ],
    gate: { command: 'npm', args: ['run', 'predeploy'], cwd: worktree },
    cleanup: { command: 'git', args: ['worktree', 'remove', '--force', worktree], cwd: repo },
  }
}
