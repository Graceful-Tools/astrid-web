import { agentEmail } from '@/lib/brand/agent-emails'
import { FIXALL_HARNESS_MAILBOXES, isAwaitingDeployLane, parseBlockedConditions } from '@/lib/ready-queue-scope'

export interface CloudHandoffTask {
  identifier?: string | null
  completed?: boolean
  statusRole?: string | null
  assignee?: { id?: string; email?: string | null } | null
  lists?: Array<{ id: string; ownerId?: string | null }>
}
export interface CloudHandoffComment {
  authorId?: string | null
  content?: string | null
  createdAt?: string | null
  /** Who wrote it, as the comments API reports it. */
  author?: { isAIAgent?: boolean | null } | null
}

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
 * May the runner release this agent branch to the ship workflow? Only for a live
 * handoff: the task is incomplete, still in Doing (or the optional Testing column —
 * finished work awaiting its deploy stays there, R6), assigned to the branch's agent,
 * on the board, and that agent's latest marker names exactly the pushed head.
 */
export function cloudHandoffEligible(input: {
  branch: string
  headSha: string
  listId: string
  task: CloudHandoffTask
  comments: CloudHandoffComment[]
  /** ADEV-482: true when `headSha` differs from the marked sha only by merges of origin/main. */
  movedOnlyByMainMerge?: (markedSha: string, headSha: string) => boolean
}): boolean {
  const { task, comments, branch, headSha, listId } = input
  const parts = AGENT_BRANCH.exec(branch)
  const mailbox = parts && branchMailbox(parts[1])
  if (!mailbox || !parts || parts[2].toUpperCase() !== task.identifier?.toUpperCase() ||
      !/^[0-9a-f]{40}$/.test(headSha) || !isAwaitingDeployLane(task) ||
      task.assignee?.email?.toLowerCase() !== agentEmail(mailbox) || !task.assignee?.id ||
      !task.lists?.some(list => list.id === listId)) return false
  const namesHead = (marked: string | null | undefined) =>
    Boolean(marked) && (marked === headSha || input.movedOnlyByMainMerge?.(marked as string, headSha) === true)
  return namesHead(parseBlockedConditions(comments).awaitingDeploy) &&
    namesHead(parseBlockedConditions(comments.filter(comment => comment.authorId === task.assignee?.id)).awaitingDeploy)
}

/**
 * ADEV-482: a handoff goes stale when only a merge of main moves the head (#1136). Given the
 * commits in `marked..head` (`git rev-list --parents`), the head is still the handed-off work
 * when every one of them is a merge whose extra parents are already on origin/main. CI runs on
 * the new head, so a badly resolved conflict still fails the gate rather than landing.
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

/**
 * ADEV-482: the line an agent writes in a Decision card that asks the board's owner to let the
 * ship bot land a PR it would otherwise hold for a person (a `.github/` change, or a failed or
 * high-risk security review). It names the exact head, so a push after the card voids it.
 */
export const MERGE_APPROVAL_REQUEST = 'MERGE-APPROVAL-REQUEST:'

/** The card an agent posts on the task. Option 1 is the approval; the apps draw it as a button. */
export function mergeApprovalRequestComment(input: { prNumber: number; headSha: string; why: string }): string {
  return [
    input.why,
    '',
    `**Decision:** let the ship bot land #${input.prNumber}?`,
    '- **1.** Land it (recommended)',
    '- **2.** Not yet',
    '',
    `${MERGE_APPROVAL_REQUEST} #${input.prNumber} ${input.headSha}`,
  ].join('\n')
}

const OPTION_ONE = /^\s*1\s*[\u2014\u2013-]/

/**
 * ADEV-482: has the board's owner approved landing this PR at this exact head, from Astrid? Jon,
 * 2026-11-29: "I want to be able to work on Astrid. Not go to GitHub!"
 *
 * True only when all hold:
 * - the task's assignee (the agent doing the work) posted a card whose MERGE-APPROVAL-REQUEST
 *   line names this PR and its current head. Only the newest such card counts;
 * - after that card, a person who owns one of the task's lists answered option 1 ("1 — Land it").
 *   An agent's comment never counts, whatever it says, and neither does anyone who is not an owner.
 */
export function personApprovedMerge(input: MergeCardInput): boolean {
  const newest = newestMergeCardForHead(input)
  if (!newest) return false
  const { task, comments } = input
  const owners = ownerIds(task)
  return comments.some(comment =>
    commentTime(comment) > commentTime(newest) &&
    Boolean(comment.authorId) && owners.has(comment.authorId as string) &&
    comment.author != null && comment.author.isAIAgent !== true &&
    OPTION_ONE.test(comment.content ?? ''))
}

const ownerIds = (task: CloudHandoffTask) =>
  new Set((task.lists ?? []).map(list => list.ownerId).filter((id): id is string => Boolean(id)))

const heldByBoardOwner = (task: CloudHandoffTask) => {
  const holder = task.assignee?.id
  return Boolean(holder) && ownerIds(task).has(holder as string)
}

/**
 * ADEV-520: the agent to hand an approved task back to. A merge card parks the task in Ready with
 * a board owner; once an owner has tapped "1 — Land it" the ship tick returns it, in Doing, to the
 * agent that wrote the card, and the usual checks then land it. Null when the task is not held by
 * an owner, the card is the owner's own assignee's, or the owner has not approved (option 2 or
 * any other reply leaves it with them).
 */
export function mergeCardReturn(input: MergeCardInput): string | null {
  const { task } = input
  if (!task.assignee?.id || !heldByBoardOwner(task)) return null
  const card = newestMergeCardForHead(input)
  if (!card?.authorId || card.authorId === task.assignee.id || !personApprovedMerge(input)) return null
  return card.authorId
}

interface MergeCardInput {
  prNumber: number
  headSha: string
  task: CloudHandoffTask
  comments: CloudHandoffComment[]
}

const commentTime = (comment: CloudHandoffComment) => new Date(comment.createdAt ?? 0).getTime()

/**
 * The assignee's newest MERGE-APPROVAL-REQUEST card for this PR, when it names `headSha`.
 * A newer card for another head, or a push after the card, makes it null.
 */
function newestMergeCardForHead({ prNumber, headSha, task, comments }: MergeCardInput): CloudHandoffComment | null {
  const requestLine = new RegExp(`^${MERGE_APPROVAL_REQUEST}\\s+#(\\d+)\\s+([0-9a-f]{40})\\s*$`, 'm')
  // ADEV-520: a card waiting on the owner's tap sits in Ready, assigned to the owner, so an AI
  // agent's card also counts while a board owner holds the task.
  const heldByOwner = heldByBoardOwner(task)
  const newest = comments
    .filter(comment => comment.authorId &&
      (comment.authorId === task.assignee?.id || (heldByOwner && comment.author?.isAIAgent === true)))
    .map(comment => ({ comment, match: requestLine.exec(comment.content ?? '') }))
    .filter(({ match }) => match && Number(match[1]) === prNumber)
    .sort((a, b) => commentTime(b.comment) - commentTime(a.comment))[0]
  return newest && newest.match![2] === headSha ? newest.comment : null
}

/**
 * ADEV-491: is a merge card for this PR's current head open (or approved)? While it is, the ship
 * bot must not send the task back for the failed security review the card asks the owner to
 * overrule: doing so voided ADEV-482's handoff 19 seconds after its card was posted.
 */
export function mergeCardForHead(input: MergeCardInput): boolean {
  return newestMergeCardForHead(input) !== null
}
