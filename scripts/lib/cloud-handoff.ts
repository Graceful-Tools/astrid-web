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
  author?: { isAIAgent?: boolean | null; email?: string | null } | null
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
  // ADEV-756: the marker parser takes 7–40 hex characters, so a short sha the head starts with
  // names that head. ADEV-747's `AWAITING-DEPLOY: ed6587fe` sat green and unlanded for 5 hours.
  const isHead = (marked: string) =>
    marked === headSha || (/^[0-9a-f]{7,39}$/i.test(marked) && headSha.startsWith(marked.toLowerCase()))
  const namesHead = (marked: string | null | undefined) =>
    Boolean(marked) && (isHead(marked as string) || input.movedOnlyByMainMerge?.(marked as string, headSha) === true)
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
}): boolean {
  const { branch, headSha, prNumber, listId, task, comments } = input
  if (task.completed || (task.statusRole ?? '').trim().toLowerCase() !== 'ready' || !heldByOwner(task)) return false
  const mailbox = branchMailbox(AGENT_BRANCH.exec(branch)?.[1] ?? '')
  const marker = [...comments]
    .sort((a, b) => commentTime(b) - commentTime(a))
    .find(comment => claimsCloudHandoff([comment]))
  if (!mailbox || !marker?.authorId || marker.author?.isAIAgent !== true ||
      marker.author.email?.toLowerCase() !== agentEmail(mailbox)) return false
  // Everything else is the ordinary rule, asked as if the marker's agent still held the task in Doing.
  const asAgents = { ...task, statusRole: 'doing', assignee: { id: marker.authorId, email: marker.author.email } }
  return cloudHandoffEligible({ branch, headSha, listId, task: asAgents, comments }) &&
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
  return `marker sha ${marked} names another commit than head ${input.headSha}`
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
/** ADEV-866: option 1's label, the words an owner types instead of tapping: "Land it", "1", "1 Land it". */
const OPTION_ONE_TYPED = /^(?:1[\s.):]*)?(?:land it)?$/i

/** The card tap ("1 \u2014 Land it") or an owner's typed reply that is just option 1's label. */
const isOptionOneReply = (content: string) => {
  if (OPTION_ONE.test(content)) return true
  const words = content.trim().replace(/[\s.!,;:)]+$/, '').replace(/\s+/g, ' ')
  return words !== '' && OPTION_ONE_TYPED.test(words)
}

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
  return newest !== null && ownerTappedAfter(input.task, input.comments, newest)
}

/**
 * ADEV-520: where a task goes once its agent has posted a merge card: to the board's owner, in
 * Ready, so it shows as theirs to answer (Jon, 2026-12-01: "Those should be on me reassigned to me
 * to provide feedback and moved to ready"). Null when the board has no owner to hand it to.
 */
export function mergeCardHandover(task: Pick<CloudHandoffTask, 'lists'>): { assigneeId: string; statusRole: 'ready' } | null {
  const owner = (task.lists ?? []).map(list => list.ownerId).find((id): id is string => Boolean(id))
  return owner ? { assigneeId: owner, statusRole: 'ready' } : null
}

/**
 * ADEV-520: the agent an approved task goes back to, or null. The owner holds the task in Ready
 * while the card is open; once an owner answers the newest card "1 — Land it", the ship bot hands
 * the task back, in Doing, to the AI agent that wrote that card, and the ordinary landing checks
 * (agent branch, handoff marker, head sha, green checks) decide from there. "2 — Not yet", any
 * other reply, or no reply leaves it with the owner.
 *
 * ADEV-546: not when the PR changes `.github/workflows/` and the ship job holds no workflow lander
 * token. Then it cannot merge it even when approved, so the owner merges it on GitHub and the task
 * stays with them; handing it back only bounced it to an agent that can merge nothing (ADEV-523,
 * PR #1190).
 */
export function mergeCardReturn(input: MergeCardInput): string | null {
  const { task, comments } = input
  if (task.completed || (task.statusRole ?? '').trim().toLowerCase() !== 'ready') return null
  if (changesWorkflowFiles(input.files).length && !input.canMergeWorkflows) return null
  // The card for this PR at its current head: a tap on an older head or a superseded card is void.
  const card = newestMergeCardForHead(input)
  if (!card || card.author?.isAIAgent !== true || !ownerTappedAfter(task, comments, card)) return null
  // ADEV-601: the tap itself reassigns the task to the agent and leaves it in Ready, so the card's
  // author holding it in Ready is the same state as the owner holding it: move it to Doing.
  if (!heldByOwner(task) && task.assignee?.id !== card.authorId) return null
  return card.authorId ?? null
}

interface MergeCardInput {
  prNumber: number
  headSha: string
  task: CloudHandoffTask
  comments: CloudHandoffComment[]
  /** The PR's changed files, when read; a workflow change keeps the task with the owner. */
  files?: Array<{ path: string }>
  /**
   * The ship job holds the workflow lander token (2026-12-05), so an approved workflow PR can land
   * and its task goes back to the agent like any other.
   */
  canMergeWorkflows?: boolean
}

/** The `.github/workflows/` paths a PR changes. Merging one needs a token with the `workflows` permission. */
export function changesWorkflowFiles(files: Array<{ path: string }> | undefined): string[] {
  return (files ?? []).map(file => file.path).filter(path => path.startsWith('.github/workflows/'))
}

const commentTime = (comment: CloudHandoffComment) => new Date(comment.createdAt ?? 0).getTime()

const REQUEST_LINE = new RegExp(`^${MERGE_APPROVAL_REQUEST}\\s+#(\\d+)\\s+([0-9a-f]{40})\\s*$`, 'm')

const boardOwners = (task: CloudHandoffTask) =>
  new Set((task.lists ?? []).map(list => list.ownerId).filter((id): id is string => Boolean(id)))

/** ADEV-520: the task waits on its board's owner, who holds it, in Ready, while a card is open. */
export const heldByOwner = (task: CloudHandoffTask) =>
  Boolean(task.assignee?.id) && boardOwners(task).has(task.assignee!.id!)

/**
 * Whose card counts: the assignee's, as before; or, while a board owner holds the task (ADEV-520:
 * the agent hands it over with the card), an AI agent's. Never another person's.
 */
const cardAuthorCounts = (task: CloudHandoffTask, comment: CloudHandoffComment) =>
  Boolean(comment.authorId) && (comment.authorId === task.assignee?.id ||
    (heldByOwner(task) && comment.author?.isAIAgent === true))

/** An owner's "1 — Land it" after `card`. An agent's comment never counts, whatever it says. */
const ownerTappedAfter = (task: CloudHandoffTask, comments: CloudHandoffComment[], card: CloudHandoffComment) => {
  const owners = boardOwners(task)
  return comments.some(comment =>
    commentTime(comment) > commentTime(card) &&
    Boolean(comment.authorId) && owners.has(comment.authorId!) &&
    comment.author != null && comment.author.isAIAgent !== true &&
    isOptionOneReply(comment.content ?? ''))
}

/**
 * The newest MERGE-APPROVAL-REQUEST card for this PR whose author counts, when it names `headSha`.
 * A newer card for another head, or a push after the card, makes it null.
 */
function newestMergeCardForHead({ prNumber, headSha, task, comments }: MergeCardInput): CloudHandoffComment | null {
  // A newer card for this PR from anyone supersedes an older one: it must not leave an earlier tap standing.
  const newest = comments
    .map(comment => ({ comment, match: REQUEST_LINE.exec(comment.content ?? '') }))
    .filter(({ match }) => match && Number(match[1]) === prNumber)
    .sort((a, b) => commentTime(b.comment) - commentTime(a.comment))[0]
  return newest && cardAuthorCounts(task, newest.comment) && newest.match![2] === headSha ? newest.comment : null
}

/**
 * ADEV-491: is a merge card for this PR's current head open (or approved)? While it is, the ship
 * bot must not send the task back for the failed security review the card asks the owner to
 * overrule: doing so voided ADEV-482's handoff 19 seconds after its card was posted.
 */
export function mergeCardForHead(input: MergeCardInput): boolean {
  return newestMergeCardForHead(input) !== null
}
