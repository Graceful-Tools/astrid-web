/**
 * astrid-core work handed off by a cloud run, and landed by the ship workflow (AWTD-1682).
 *
 * Jon, 2026-11-15: core work belongs to the web and iOS loops (docs/FIXALL_WORKFLOW.md →
 * *astrid-core is worked by web and iOS*). The web board's unattended worker is
 * `agent-run.yml`, so a `[core]` task there is fixed in the sibling astrid-core checkout and
 * its PR is opened on astrid-core.
 *
 * astrid-core has no deploy, so merged to `main` is done. The handoff therefore says which PR
 * it waits on, not which commit production must serve:
 *
 *   AWAITING-MERGE: Graceful-Tools/astrid-core#<n> <full head sha>
 *
 * `scripts/land-and-deploy.ts --core-repo` merges an eligible PR (at most `--max-land` a tick)
 * and completes every task whose PR is merged at its recorded head, whoever merged it.
 *
 * Pure functions over fetched data, as in land-and-deploy's own lib, so the rules are tested
 * without a network: tests/scripts/core-landing.test.ts.
 */
import { agentEmail } from '@/lib/brand/agent-emails'
import { isAwaitingDeployLane, parseBlockedConditions } from '@/lib/ready-queue-scope'
import { AGENT_BRANCH, branchMailbox, heldByOwner, markerNamesHead, staleMarkerReason, type CloudHandoffComment, type CloudHandoffTask } from './cloud-handoff'
import { isHarnessAgent, mayLandFrom, type OwnAgent } from './own-agents'
import { MERGED_REPORT_PREFIX, baseBranchHold, landablePullRequests, type LandDecision, type PullRequestSummary } from './land-and-deploy'
import type { SiblingMainMerge } from './sibling-main-merge'

/** The core repository the web board's cloud worker opens PRs on. */
export const CORE_REPO = 'Graceful-Tools/astrid-core'

export interface AwaitingMerge {
  repo: string
  number: number
  sha: string
}

// A line of its own, like AWAITING-DEPLOY: prose that mentions the marker is not one.
const AWAITING_MERGE_LINE = /^\s*awaiting-merge:\s*([\w.-]+\/[\w.-]+)#(\d+)\s+([0-9a-f]{7,40})\b/i

/** The marker a comment carries, or null. The last such line in the comment wins. */
export function parseAwaitingMerge(content: string | null | undefined): AwaitingMerge | null {
  let found: AwaitingMerge | null = null
  for (const line of (content ?? '').split('\n')) {
    const match = AWAITING_MERGE_LINE.exec(line)
    if (match) found = { repo: match[1], number: Number(match[2]), sha: match[3].toLowerCase() }
  }
  return found
}

/** The line a run ends its report with. One place, so the docs and the parser agree. */
export function awaitingMergeMarker(handoff: AwaitingMerge): string {
  return `AWAITING-MERGE: ${handoff.repo}#${handoff.number} ${handoff.sha}`
}

export type Handoff = ({ kind: 'merge' } & AwaitingMerge) | { kind: 'deploy'; sha: string }

const time = (value: string | Date | null | undefined) => {
  const at = value ? new Date(value).getTime() : NaN
  return Number.isNaN(at) ? 0 : at
}

/**
 * The task's current handoff: the newest comment carrying either marker. A web
 * `AWAITING-DEPLOY` after a core `AWAITING-MERGE` replaces it, and the other way round,
 * so a task never waits on two things at once.
 */
export function latestHandoff(
  comments: Array<{ content?: string | null; createdAt?: string | Date | null }>,
): Handoff | null {
  const newestFirst = [...comments].sort((a, b) => time(b.createdAt) - time(a.createdAt))
  for (const comment of newestFirst) {
    const merge = parseAwaitingMerge(comment.content)
    if (merge) return { kind: 'merge', ...merge }
    const deploy = parseBlockedConditions([{ content: comment.content ?? '' }]).awaitingDeploy
    if (deploy) return { kind: 'deploy', sha: deploy }
  }
  return null
}

/**
 * ADEV-537: which tasks the merge-completion check reads. The awaiting-deploy lane (Doing, Testing)
 * as before, and also a task its board's owner holds in Ready under an AI agent's newest
 * `AWAITING-MERGE` marker. ADEV-520 hands a task waiting on the owner to them in Ready, and a
 * `.github/workflows/` PR is one the ship bot cannot land, so the owner merges it by hand; without
 * this its task never completes, and a client task Waiting on it never wakes.
 */
export function awaitingMergeCompletionLane(task: CloudHandoffTask, comments: CloudHandoffComment[]): boolean {
  return isAwaitingDeployLane(task) || Boolean(ownerHeldMergeHandoff(task, comments))
}

/** The agent's AWAITING-MERGE comment on an open task the board's owner holds in Ready, or null. */
function ownerHeldMergeHandoff(task: CloudHandoffTask, comments: CloudHandoffComment[]): CloudHandoffComment | null {
  if (task.completed || (task.statusRole ?? '').trim().toLowerCase() !== 'ready' || !heldByOwner(task)) return null
  const newestFirst = [...comments].sort((a, b) => time(b.createdAt) - time(a.createdAt))
  const handoff = newestFirst.find(c => parseAwaitingMerge(c.content) || parseBlockedConditions([{ content: c.content ?? '' }]).awaitingDeploy)
  return handoff && parseAwaitingMerge(handoff.content) && handoff.author?.isAIAgent === true ? handoff : null
}

/**
 * ADEV-548: whose name core merge completion signs with. Doing/Testing: the assignee, as before. A
 * task the owner holds in Ready (ADEV-537): the agent who wrote the AWAITING-MERGE marker, because the
 * assignee is the owner, and signing as them found no agent mailbox, so the task never completed.
 */
export function coreCompletionAgentEmail(task: CloudHandoffTask, comments: CloudHandoffComment[]): string | null {
  return coreCompletionSigner(task, comments)?.email ?? null
}

/**
 * ADEV-548 (Copilot on #1192): who core merge completion signs as, with the agent id to write under
 * when it is already known. On an owner-held task that is the marker's own authorId, the validated
 * agent identity: re-resolving it from the mailbox can come back empty, and the write would then be
 * signed as the OAuth client owner. A Doing/Testing task has no id here (null) and resolves its
 * assignee as before. Null when there is nobody to sign as.
 */
export function coreCompletionSigner(
  task: CloudHandoffTask,
  comments: CloudHandoffComment[],
): { email: string; authorId: string | null } | null {
  if (isAwaitingDeployLane(task)) return task.assignee?.email ? { email: task.assignee.email, authorId: null } : null
  const marker = ownerHeldMergeHandoff(task, comments)
  return marker?.author?.email && marker.authorId ? { email: marker.author.email, authorId: marker.authorId } : null
}

/**
 * ADEV-546: the web counterpart. A `.github/workflows/` PR stays with the owner, in Ready, while
 * they merge it on GitHub, but web completion read only Doing/Testing, so its task would never
 * complete once production served it ("Dependabot PRs on web can never go green", ADEV-523). Returns
 * the agent's `AWAITING-DEPLOY` comment when that is the newest handoff on an open task the board's
 * owner holds in Ready, so the completion is attributed to that agent; null otherwise, including for
 * Doing/Testing, which the existing lane already reads.
 */
export function awaitingDeployCompletionHandoff(task: CloudHandoffTask, comments: CloudHandoffComment[]): CloudHandoffComment | null {
  if (task.completed || (task.statusRole ?? '').trim().toLowerCase() !== 'ready' || !heldByOwner(task)) return null
  const newestFirst = [...comments].sort((a, b) => time(b.createdAt) - time(a.createdAt))
  const handoff = newestFirst.find(c => parseAwaitingMerge(c.content) || parseBlockedConditions([{ content: c.content ?? '' }]).awaitingDeploy)
  if (!handoff || parseAwaitingMerge(handoff.content) || handoff.author?.isAIAgent !== true) return null
  return handoff
}

/**
 * ADEV-266: finished work whose assignee went missing. The ship job needs the assignee's own
 * current marker, and two core handoffs lost the assignee after the marker (ADEV-263 was
 * "reassigned from Claude Agent to Unassigned" ten seconds after it). Whatever did it, the
 * marker's author is still on record: when the task is open in Doing/Testing with nobody on it
 * and the newest handoff comment was written by `agentId`, that agent owns it again.
 */
export function orphanedHandoffOwner(input: {
  task: CloudHandoffTask
  comments: Array<{ authorId?: string | null; content?: string | null; createdAt?: string | Date | null }>
  agentId: string | null
}): boolean {
  const { task, comments, agentId } = input
  if (!agentId || task.assignee?.id || !isAwaitingDeployLane(task)) return false
  const newest = [...comments]
    .filter(comment => latestHandoff([comment]))
    .sort((a, b) => time(b.createdAt) - time(a.createdAt))[0]
  return newest?.authorId === agentId
}

/** Which of `candidates` (the shared agent, or a personal one, ADEV-1403) an orphaned handoff goes back to, or null. */
export function orphanedHandoffAuthor<T extends { id: string }>(input: {
  task: CloudHandoffTask
  comments: Array<{ authorId?: string | null; content?: string | null; createdAt?: string | Date | null }>
  candidates: readonly T[]
}): T | null {
  const { task, comments, candidates } = input
  return candidates.find(agent => orphanedHandoffOwner({ task, comments, agentId: agent.id })) ?? null
}

/** A core PR as `gh pr list --repo <core> --json` reports it. */
export interface CorePullRequest extends PullRequestSummary {
  /** `gh pr list --json isCrossRepository`: the PR comes from a fork. */
  isCrossRepository?: boolean
}

/**
 * May the ship workflow merge this core PR? The web rule (cloudHandoffEligible) with the
 * core marker: an agent branch naming the task, the task incomplete in Doing or Testing,
 * assigned to that branch's agent, on the board, and both the newest handoff overall and
 * the assignee's own newest handoff name exactly this repo, this PR and its head (in full, or
 * by a short sha it starts with: markerNamesHead, ADEV-1480).
 *
 * ADEV-686: `listId` may name several boards. A sibling repo (astrid-android, astrid-code)
 * accepts its own board and the Web board, where its core-owned tasks are filed.
 */
export function coreHandoffEligible(input: {
  repo: string
  pr: CorePullRequest
  listId: string | readonly string[]
  task: CloudHandoffTask
  comments: CloudHandoffComment[]
  /** This key's personal agents (ADEV-1403), as in cloudHandoffEligible. */
  ownAgents?: readonly OwnAgent[]
  /** ADEV-1482: true when the head differs from the marked sha only by clean merges of main. */
  movedOnlyByMainMerge?: SiblingMainMerge
}): boolean {
  const { repo, pr, task, comments } = input
  const boards: readonly string[] = typeof input.listId === 'string' ? [input.listId] : input.listId
  const parts = AGENT_BRANCH.exec(pr.headRefName)
  const mailbox = parts && branchMailbox(parts[1])
  const head = pr.headRefOid ?? ''
  if (!parts || !mailbox || parts[2].toUpperCase() !== task.identifier?.toUpperCase() ||
      !/^[0-9a-f]{40}$/.test(head) || pr.baseRefName !== 'main' || !isAwaitingDeployLane(task) ||
      !task.assignee?.id ||
      !mayLandFrom({ email: task.assignee.email, mailbox, lists: task.lists, boardIds: boards, own: input.ownAgents })) return false
  const names = (handoff: Handoff | null) =>
    handoff?.kind === 'merge' && handoff.repo.toLowerCase() === repo.toLowerCase() &&
    handoff.number === pr.number &&
    (markerNamesHead(handoff.sha, head) || input.movedOnlyByMainMerge?.(handoff.sha, head) === true)
  return names(latestHandoff(comments)) &&
    names(latestHandoff(comments.filter(comment => comment.authorId === task.assignee?.id)))
}

/** A board task whose newest handoff is an AWAITING-MERGE marker, and the PR that marker names. */
export interface MergeHandoffHolder {
  id?: string
  identifier?: string | null
  assignee?: { email?: string | null } | null
  repo: string
  number: number
  /** `isAwaitingMerge`: not released, reworked or sent back since. Only such a task is sent back (ADEV-1362). */
  current?: boolean
}

/** The board tasks whose newest handoff is an AWAITING-MERGE on `repo`, current ones first. */
export function mergeHandoffHolders(
  repo: string,
  tasks: Array<{ task: { id?: string; identifier?: string | null; assignee?: { email?: string | null } | null }; comments: CloudHandoffComment[]; current?: boolean }>,
): MergeHandoffHolder[] {
  const holders: MergeHandoffHolder[] = []
  for (const { task, comments, current } of tasks) {
    const handoff = latestHandoff(comments)
    if (handoff?.kind === 'merge' && handoff.repo.toLowerCase() === repo.toLowerCase()) {
      holders.push({ id: task.id, identifier: task.identifier, assignee: task.assignee, repo: handoff.repo, number: handoff.number, current })
    }
  }
  return holders.sort((a, b) => Number(b.current ?? false) - Number(a.current ?? false))
}

/**
 * ADEV-812: why a core (or sibling repo) PR is not an eligible handoff, or null when it is. The ship
 * bot printed "absent, stale, or no longer eligible" for every refusal, which hid the commonest one:
 * a split task's branch named for its parent (`agent/claude-code/ADEV-696-…` holding ADEV-797's
 * work), or a Windows loop branch carrying a task uuid prefix. `coreHandoffEligible` reads the task
 * the branch names, so neither could ever land. `holders` are the board's AWAITING-MERGE tasks
 * (mergeHandoffHolders), so the reason can name the task that actually holds this PR's handoff.
 */
export function coreHandoffHoldReason(input: {
  repo: string
  pr: CorePullRequest
  listId: string | readonly string[]
  /** The task the branch names, when it names one and it could be read. */
  task?: CloudHandoffTask | null
  comments?: CloudHandoffComment[]
  holders?: MergeHandoffHolder[]
  ownAgents?: readonly OwnAgent[]
  /** As in coreHandoffEligible. */
  movedOnlyByMainMerge?: SiblingMainMerge
}): string | null {
  const { repo, pr } = input
  const parts = AGENT_BRANCH.exec(pr.headRefName)
  const key = parts?.[2]?.toUpperCase() ?? null
  const holder = (input.holders ?? []).find(h =>
    h.repo.toLowerCase() === repo.toLowerCase() && h.number === pr.number)
  const heldBy = holder?.identifier?.toUpperCase()
  if (heldBy && heldBy !== key) {
    return key
      ? `branch names ${key}, the handoff is on ${heldBy}: rename the branch to agent/<agent>/${heldBy}-…`
      : `branch names no task identifier (${pr.headRefName}), the handoff is on ${heldBy}: rename the branch to agent/<agent>/${heldBy}-…`
  }
  if (!parts) {
    return `branch names no task identifier (${pr.headRefName}): an agent branch is agent/<agent>/<IDENTIFIER>-…, never a uuid prefix`
  }
  if (!branchMailbox(parts[1])) return `branch agent "${parts[1]}" is not a known agent mailbox`
  const wrongBase = baseBranchHold(pr)
  if (wrongBase) return wrongBase
  const task = input.task
  if (!task) return `task ${key} could not be read`
  if (task.identifier?.toUpperCase() !== key) return `branch names ${key}, the task read is ${task.identifier ?? 'unidentified'}`
  if (coreHandoffEligible({ ...input, task, comments: input.comments ?? [] })) return null
  if (!isAwaitingDeployLane(task)) return `${key} is ${task.completed ? 'completed' : `in ${task.statusRole || 'no status'}`}, not Doing or Testing`
  const mailbox = branchMailbox(parts[1])!
  if (!task.assignee?.id || !isHarnessAgent(task.assignee.email, agentEmail(mailbox), input.ownAgents)) {
    return `${key} is assigned to ${task.assignee?.email ?? 'nobody'}, not ${agentEmail(mailbox)}`
  }
  const boards: readonly string[] = typeof input.listId === 'string' ? [input.listId] : input.listId
  if (!task.lists?.some(list => boards.includes(list.id))) return `${key} is not on an accepted board`
  if (!mayLandFrom({ email: task.assignee.email, mailbox, lists: task.lists, boardIds: boards, own: input.ownAgents })) {
    return `${key} is assigned to ${task.assignee.email}, whose owner does not own this board`
  }
  const handoff = latestHandoff(input.comments ?? [])
  if (handoff?.kind !== 'merge') return `${key}'s newest handoff is ${handoff ? 'an AWAITING-DEPLOY' : 'missing'}, not AWAITING-MERGE: ${repo}#${pr.number}`
  if (handoff.repo.toLowerCase() !== repo.toLowerCase() || handoff.number !== pr.number) {
    return `${key}'s handoff names ${handoff.repo}#${handoff.number}, not ${repo}#${pr.number}`
  }
  if (!markerNamesHead(handoff.sha, pr.headRefOid ?? '')) {
    if (handoff.sha.length === 40 && pr.headRefOid) return staleMarkerReason(handoff.sha, pr.headRefOid)
    return `${key}'s handoff names ${handoff.sha.slice(0, 12)}, the head is ${(pr.headRefOid ?? '').slice(0, 12)}`
  }
  return `${key}'s assignee has not written their own current handoff for ${repo}#${pr.number}`
}

/**
 * ADEV-482: a core PR with no agent branch that changes only `contracts/fixtures/**` (the
 * fixture-sync bot) or only `CONSUMERS.md` (a client's pin row) needs no person. Same-repo
 * branch into main, every path visible (gh lists at most 100), and the ordinary gates still
 * apply: green checks, which on core include `check-pins` for a CONSUMERS row. A fork's PR
 * never qualifies.
 */
export function routineCorePullRequest(pr: CorePullRequest): boolean {
  const files = pr.files
  if (!files || files.length === 0 || files.length >= 100 || pr.baseRefName !== 'main' || pr.isCrossRepository) return false
  return files.every(file => file.path.startsWith('contracts/fixtures/') && !file.path.includes('..')) ||
    files.every(file => file.path === 'CONSUMERS.md')
}

/**
 * Which core PRs to land. A core PR carries no runner marker in its body (the runner never
 * edits a core PR), so the board handoff is the only permission, and a branch that is not
 * an agent's is refused here before landablePullRequests' marker-free rules could take it.
 */
export function landableCorePullRequests(prs: CorePullRequest[], options: { only?: number[]; canMergeWorkflows?: boolean } = {}): LandDecision {
  const skipped: LandDecision['skipped'] = []
  // A CONSUMERS.md row lands only when core's `consumer pins` check ran and passed on it: green
  // checks alone would pass a repo or run where that check is missing (security review, #1142).
  const pinsPassed = (pr: CorePullRequest) =>
    (pr.checks ?? []).some(check => check.name === 'consumer pins' && check.bucket === 'pass')
  const consumersOnly = (pr: CorePullRequest) => (pr.files ?? []).every(file => file.path === 'CONSUMERS.md')
  const routine = new Set(prs
    .filter(pr => routineCorePullRequest(pr) && (!consumersOnly(pr) || pinsPassed(pr)))
    .map(pr => pr.number))
  const candidates = prs.filter(pr => {
    if (routine.has(pr.number)) return true
    if (!AGENT_BRANCH.test(pr.headRefName) || pr.baseRefName !== 'main') {
      // ADEV-812: a uuid-prefixed agent branch whose handoff a board task holds says which task.
      const detail = pr.cloudHandoffWhy ? `: ${pr.cloudHandoffWhy}` : ''
      skipped.push({ number: pr.number, why: `not an agent handoff into main (${pr.headRefName})${detail}` })
      return false
    }
    return true
  })
  const decision = landablePullRequests(candidates, { requireRunnerMarker: false, only: options.only, routine, canMergeWorkflows: options.canMergeWorkflows })
  return { land: decision.land, skipped: [...skipped, ...decision.skipped] }
}

/** A Doing (or Testing) task whose current handoff is AWAITING-MERGE. */
export interface AwaitingMergeTask extends AwaitingMerge {
  id: string
  identifier?: string | null
}

export interface CorePullRequestState {
  state: string
  headRefOid?: string | null
  mergeCommit?: { oid?: string | null } | null
}

/**
 * Which awaiting-merge tasks are done: their PR is MERGED, at the head the marker recorded or at
 * one that only merged main since (ADEV-1482). A PR merged after more commits were pushed is not
 * the work that was handed off, so its task waits for a person, as a squash-merged web PR does.
 */
export function coreTasksMerged(input: {
  awaiting: AwaitingMergeTask[]
  pullRequest: (repo: string, number: number) => CorePullRequestState | null
  movedOnlyByMainMerge?: SiblingMainMerge
}): { done: Array<AwaitingMergeTask & { mergeSha: string }>; waiting: Array<{ task: AwaitingMergeTask; why: string }> } {
  const done: Array<AwaitingMergeTask & { mergeSha: string }> = []
  const waiting: Array<{ task: AwaitingMergeTask; why: string }> = []
  for (const task of input.awaiting) {
    const pr = input.pullRequest(task.repo, task.number)
    const mergeSha = pr?.mergeCommit?.oid
    const head = (pr?.headRefOid ?? '').toLowerCase()
    const handedOff = () => markerNamesHead(task.sha, head) ||
      Boolean(mergeSha) && input.movedOnlyByMainMerge?.(task.sha, head, mergeSha as string) === true
    if (!pr) waiting.push({ task, why: 'its PR could not be read' })
    else if (pr.state !== 'MERGED') waiting.push({ task, why: `its PR is ${pr.state.toLowerCase()}` })
    else if (!handedOff()) {
      waiting.push({ task, why: `its PR merged at ${(pr.headRefOid ?? '?').slice(0, 8)}, not the handed-off ${task.sha.slice(0, 8)}` })
    } else if (!mergeSha) waiting.push({ task, why: 'its PR reports no merge commit' })
    else done.push({ ...task, mergeSha })
  }
  return { done, waiting }
}

/**
 * The report that a core task's PR merged (ADEV-783). The task moves to Testing and a person moves
 * it to Done. It must not carry a marker line itself.
 */
export function mergedCompletionComment(input: { repo: string; number: number; sha: string; mergeSha: string }): string {
  return (
    `${MERGED_REPORT_PREFIX} ${input.repo}#${input.number} landed as merge commit \`${input.mergeSha}\` ` +
    `(handed-off head \`${input.sha.slice(0, 8)}\`). ` +
    (input.repo.toLowerCase() === CORE_REPO.toLowerCase()
      ? 'astrid-core has no deploy, so merged is as live as it gets; consumers take it with a pin bump. '
      : 'This repo ships through its own release, so merged is as live as it gets here. ') +
    'The task stays in Testing; a person moves it to Done. Reported by the runner (scripts/land-and-deploy.ts).'
  )
}
