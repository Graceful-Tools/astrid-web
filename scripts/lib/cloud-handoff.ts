import { FIXALL_HARNESS_MAILBOXES, isAwaitingDeployLane, parseBlockedConditions } from '@/lib/ready-queue-scope'
import { heldByOwner, mergeCardForHead, type CloudHandoffComment, type CloudHandoffTask } from '@/lib/merge-approval'
import { mayLandFrom, type OwnAgent } from './own-agents'

// The merge card's rules live in lib/ because the claim route reads them too (ADEV-1389).
export * from '@/lib/merge-approval'

/**
 * The mailbox an `agent/<who>/` branch belongs to. `<who>` is the harness
 * selector (`claude-code`) or its mailbox (`claude`); agents write both, and
 * run 40973959090's handoff went unregistered over that (AWTD-1416).
 */
export function branchMailbox(who: string): string | undefined {
  const key = who.toLowerCase()
  if (key in FIXALL_HARNESS_MAILBOXES) return FIXALL_HARNESS_MAILBOXES[key]
  return Object.values(FIXALL_HARNESS_MAILBOXES).includes(key) ? key : undefined
}

/**
 * Whether the task's report hands work to the deploy (`AWAITING-DEPLOY:`), so a
 * pushed branch must exist. A task closed with no code claims nothing, and its
 * missing branch is not a failure (AWTD-1416).
 */
/**
 * An agent's task branch: `agent/<mailbox or harness>/<task id>-…`.
 *
 * Any board prefix, because a task keeps its id when it moves boards: "Non repeating tasks
 * say 'never'" is AITD-582 on the web board, and spelling the id AWTD-only refused its
 * handoff and its landing (run 41621632959, PR #663). Safe to widen only because this shape
 * is matched at the start of an `agent/` branch, never anywhere in a name: a
 * `dependabot/…/prisma-7.10.0` branch is not an id. Every caller then requires the id to be
 * the task's own on the board (cloudHandoffEligible).
 */
export const AGENT_BRANCH = /^agent\/([^/]+)\/([A-Z][A-Z0-9]*-\d+)(?:$|[-/])/i

/** The task id an agent branch names, uppercased, or null for any other branch. */
export function agentBranchTaskId(branch: string): string | null {
  const id = AGENT_BRANCH.exec(branch)?.[2]
  return id ? id.toUpperCase() : null
}

/**
 * ADEV-1705: the branch to work a claimed task on, printed by the claim scripts. A task filed from
 * another board's report got a branch named after the report, which the ship bot never lands.
 */
export function branchToUse(mailbox: string, identifier: string): string {
  const harness = Object.keys(FIXALL_HARNESS_MAILBOXES).find(key => FIXALL_HARNESS_MAILBOXES[key] === mailbox) ?? mailbox
  return `Branch: agent/${harness}/${identifier}-<slug> (the ship bot does not land it from a branch named after another task)`
}

export function claimsCloudHandoff(comments: CloudHandoffComment[]): boolean {
  return Boolean(parseBlockedConditions(comments).awaitingDeploy)
}

/**
 * A handoff for a fix that an earlier PR already merged: the marker names a commit on main, so
 * there is no branch to open and nothing is broken. land-and-deploy completes the task once
 * production serves that commit. `onMain` is `git merge-base --is-ancestor <sha> origin/main`.
 */
export function handoffAlreadyOnMain(comments: CloudHandoffComment[], onMain: (sha: string) => boolean): boolean {
  const sha = parseBlockedConditions(comments).awaitingDeploy
  return Boolean(sha) && onMain(sha as string)
}

/**
 * ADEV-756: whether a handoff marker's sha names this head. The marker parsers take 7–40 hex
 * characters, so a short sha the head starts with names that head. ADEV-747's
 * `AWAITING-DEPLOY: ed6587fe` sat green and unlanded for 5 hours. AWAITING-MERGE uses the same
 * rule (core-handoff.ts, ADEV-1480).
 */
export function markerNamesHead(marked: string, headSha: string): boolean {
  return marked === headSha || (/^[0-9a-f]{7,39}$/i.test(marked) && headSha.startsWith(marked.toLowerCase()))
}

/**
 * May the runner release this agent branch to the ship workflow? Only for a live
 * handoff: the task is incomplete, still in Doing (or the optional Testing column —
 * finished work awaiting its deploy stays there, R6), assigned to the branch's agent,
 * on the board, and that agent's latest marker names exactly the pushed head. The branch's
 * agent is the shared one, or a personal agent of that kind whose owner owns the board (ADEV-1403).
 */
export function cloudHandoffEligible(input: {
  branch: string
  headSha: string
  listId: string
  task: CloudHandoffTask
  comments: CloudHandoffComment[]
  /** ADEV-482: true when `headSha` differs from the marked sha only by merges of origin/main. */
  movedOnlyByMainMerge?: (markedSha: string, headSha: string) => boolean
  /** This key's personal agents (readOwnAgents). Without them only the shared agents land. */
  ownAgents?: readonly OwnAgent[]
}): boolean {
  const { task, comments, branch, headSha, listId } = input
  const parts = AGENT_BRANCH.exec(branch)
  const mailbox = parts && branchMailbox(parts[1])
  if (!mailbox || !parts || parts[2].toUpperCase() !== task.identifier?.toUpperCase() ||
      !/^[0-9a-f]{40}$/.test(headSha) || !isAwaitingDeployLane(task) ||
      !task.assignee?.id ||
      !mayLandFrom({ email: task.assignee.email, mailbox, lists: task.lists, boardIds: [listId], own: input.ownAgents })) return false
  const namesHead = (marked: string | null | undefined) =>
    Boolean(marked) && (markerNamesHead(marked as string, headSha) || input.movedOnlyByMainMerge?.(marked as string, headSha) === true)
  return namesHead(parseBlockedConditions(comments).awaitingDeploy) &&
    namesHead(parseBlockedConditions(comments.filter(comment => comment.authorId === task.assignee?.id)).awaitingDeploy)
}

/**
 * ADEV-1399: the same handoff once its merge card is up and the board's owner holds the task, in
 * Ready (`mergeCardHandover`). `cloudHandoffEligible` refuses that lane on purpose, so following
 * ADEV-520 failed the cloud run that finished the work. True only when the branch's own agent wrote
 * the newest marker, it names this head, and a card for this PR at this head stands. The register
 * step reads this; it is not permission to land, which still needs the owner's answer.
 */
export function cardedHandoffEligible(input: {
  branch: string
  headSha: string
  prNumber: number
  listId: string
  task: CloudHandoffTask
  comments: CloudHandoffComment[]
  /** This key's personal agents, as in `cloudHandoffEligible`. */
  ownAgents?: readonly OwnAgent[]
}): boolean {
  const { branch, headSha, prNumber, listId, task, comments, ownAgents } = input
  if (task.completed || (task.statusRole ?? '').trim().toLowerCase() !== 'ready' || !heldByOwner(task)) return false
  const writtenAt = (comment: CloudHandoffComment) => new Date(comment.createdAt ?? 0).getTime()
  const marker = [...comments]
    .sort((a, b) => writtenAt(b) - writtenAt(a))
    .find(comment => claimsCloudHandoff([comment]))
  if (!marker?.authorId || marker.author?.isAIAgent !== true) return false
  // Everything else, whose branch it is included, is the ordinary rule, asked as if the marker's
  // agent still held the task in Doing.
  const asAgents = { ...task, statusRole: 'doing', assignee: { id: marker.authorId, email: marker.author.email } }
  return cloudHandoffEligible({ branch, headSha, listId, task: asAgents, comments, ownAgents }) &&
    mergeCardForHead({ prNumber, headSha, task, comments })
}

/**
 * ADEV-778: why a handoff marker does not name the pushed head, or null when it does. The ship bot
 * printed one generic line for every refusal, so a short sha sat unexplained for 5 hours.
 */
export function cloudHandoffHoldReason(input: {
  headSha: string
  comments: CloudHandoffComment[]
}): string | null {
  const marked = parseBlockedConditions(input.comments).awaitingDeploy
  if (!marked) return 'no AWAITING-DEPLOY marker with a 7–40 hex sha in the task comments'
  if (marked === input.headSha) return null
  if (marked.length < 40) {
    return input.headSha.startsWith(marked) ? null : `marker sha is short: ${marked}`
  }
  return staleMarkerReason(marked, input.headSha)
}

/** Why a full marker sha that is not the head holds a PR, in the words `stuckHandoffKind` reads (web and core, ADEV-1481). */
export function staleMarkerReason(marked: string, headSha: string): string {
  return `marker sha ${marked} names another commit than head ${headSha}`
}

/**
 * ADEV-482: a handoff goes stale when only a merge of main moves the head (#1136). Given the
 * commits `head` adds to the marked sha and to origin/main (`ownCommitsSince` in
 * main-merge-range.ts, ADEV-1275), the head is still the handed-off work when every one of them
 * is a merge whose extra parents are already on origin/main. CI runs on the new head, so a badly
 * resolved conflict still fails the gate rather than landing.
 */
export function onlyMainMergesSince(
  commits: Array<{ sha?: string; parents: string[] }>,
  onMain: (sha: string) => boolean,
  cleanMerge: (commit: { sha?: string; parents: string[] }) => boolean = () => false,
): boolean {
  // `cleanMerge` closes the evil-merge hole the security review named on #1142: a merge commit
  // can carry hand edits in its conflict resolution, which no one reviewed. Only a merge whose
  // tree is exactly what git produces by itself (`git merge-tree --write-tree`, no conflicts)
  // counts. With no checker, nothing counts.
  return commits.length > 0 && commits.every(commit =>
    commit.parents.length >= 2 && commit.parents.slice(1).every(onMain) && cleanMerge(commit))
}

/**
 * Which of a branch's PRs is the handoff (ADEV-338). `gh pr list --head <branch> --state all`
 * lists a closed PR from an earlier attempt as readily as the open one, and the runner took
 * the first: ADEV-306's agent updated its open PR at the recorded sha, an older closed one
 * sorted first, and the check failed the run (exit 3). The open, main-targeted PR at the
 * recorded sha wins; then any open PR on the branch; then the first, so a branch with only a
 * stale PR is still refused.
 */
export function pickHandoffPr<T extends { state: string; baseRefName: string; headRefOid: string }>(
  prs: readonly T[],
  awaitingSha: string | null | undefined,
): T | undefined {
  return (
    prs.find(pr => pr.state === 'OPEN' && pr.baseRefName === 'main' && pr.headRefOid === awaitingSha) ??
    prs.find(pr => pr.state === 'OPEN') ??
    prs[0]
  )
}
