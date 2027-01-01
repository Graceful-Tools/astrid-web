/**
 * The merge approval card: an agent asks a board owner to let the ship bot land a held PR, and the
 * owner answers on the task. One copy of who may ask, who may approve and what counts as a yes, for
 * the ship bot (through scripts/lib/cloud-handoff.ts) and the claim route (ADEV-1389).
 */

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
  createdAt?: string | Date | null
  /** Who wrote it, as the comments API reports it. */
  author?: { isAIAgent?: boolean | null; email?: string | null } | null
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
export const isOptionOneReply = (content: string) => {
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
  return mergeApprovedAt(input) !== null
}

/** ADEV-1616: when that approval came (ms): the owner's first option 1 after the card. Null when not approved. */
export function mergeApprovedAt(input: MergeCardInput): number | null {
  const card = newestMergeCardForHead(input)
  if (!card) return null
  const taps = input.comments.filter(comment => isTapAfter(input.task, comment, card)).map(commentTime)
  return taps.length ? Math.min(...taps) : null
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

/** A person's "1 — Land it", whoever they are. An agent's comment never counts, whatever it says. */
const isPersonTap = (comment: CloudHandoffComment) =>
  Boolean(comment.authorId) && comment.author != null && comment.author.isAIAgent !== true &&
  isOptionOneReply(comment.content ?? '')

/** The only tap that approves: an owner's. */
const isOwnerTap = (task: CloudHandoffTask, comment: CloudHandoffComment) =>
  isPersonTap(comment) && boardOwners(task).has(comment.authorId!)

const isTapAfter = (task: CloudHandoffTask, comment: CloudHandoffComment, card: CloudHandoffComment) =>
  commentTime(comment) > commentTime(card) && isOwnerTap(task, comment)

const ownerTappedAfter = (task: CloudHandoffTask, comments: CloudHandoffComment[], card: CloudHandoffComment) =>
  comments.some(comment => isTapAfter(task, comment, card))

/**
 * ADEV-1389: is the owner's approval all that has been said since the handoff at `since`? Then the
 * handoff still stands: nobody asked for the work to be redone. True when the newest card (for
 * whichever PR it names) is approved, and every later comment is a card that counts or a person's
 * option 1. Any other words, "2 — Not yet" included, make it false. System events (no author) are
 * nobody's words: the tap itself writes one when it reassigns the task.
 */
export function onlyMergeApprovalSince(input: SinceHandoff): boolean {
  const card = newestMergeCard(input.comments)
  return Boolean(card) && personApprovedMerge({ ...card!, task: input.task, comments: input.comments }) &&
    onlyCardsAndTapsSince(input)
}

/**
 * ADEV-1716: the card that somebody who does not own the board answered "1 — Land it", when no owner
 * has and nothing else was said since the handoff at `since`; otherwise null. That tap approves
 * nothing, but it asks for the work to land, not to be redone, so the handoff stands and the
 * question is still the owner's. Ask with the owner as the task's assignee: they are who it goes to.
 */
export function mergeCardOnlyOthersApproved(input: SinceHandoff): { prNumber: number; headSha: string } | null {
  const { task, comments } = input
  const found = newestMergeCard(comments)
  const card = found && newestMergeCardForHead({ ...found, task, comments })
  if (!card || ownerTappedAfter(task, comments, card)) return null
  const tapped = comments.some(comment => commentTime(comment) > commentTime(card) && isPersonTap(comment))
  return tapped && onlyCardsAndTapsSince(input) ? found : null
}

interface SinceHandoff {
  task: CloudHandoffTask
  comments: CloudHandoffComment[]
  since: string | Date
}

/** What the newest card asks about, whichever PR it names and whoever wrote it. */
function newestMergeCard(comments: CloudHandoffComment[]): { prNumber: number; headSha: string } | null {
  const newest = comments
    .map(comment => ({ comment, match: REQUEST_LINE.exec(comment.content ?? '') }))
    .filter(({ match }) => match)
    .sort((a, b) => commentTime(b.comment) - commentTime(a.comment))[0]
  return newest?.match ? { prNumber: Number(newest.match[1]), headSha: newest.match[2] } : null
}

const onlyCardsAndTapsSince = ({ task, comments, since }: SinceHandoff) =>
  comments
    .filter(comment => comment.authorId && commentTime(comment) > new Date(since).getTime())
    .every(comment => isPersonTap(comment) ||
      (REQUEST_LINE.test(comment.content ?? '') && cardAuthorCounts(task, comment)))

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
 * ADEV-1717: the open merge card that a person who owns none of the task's lists just answered with
 * option 1, or null. Their tap approves nothing, yet any reply makes a card inert in every app, so the
 * owner needs a fresh one. Null once an owner has said anything since the card: the answer is theirs.
 */
export function mergeCardTappedByNonOwner(input: {
  task: CloudHandoffTask
  /** The thread, the reply included. */
  comments: CloudHandoffComment[]
  reply: CloudHandoffComment
}): { authorId: string; prNumber: number; headSha: string } | null {
  const { task, comments, reply } = input
  const owners = boardOwners(task)
  if (!owners.size || !reply.authorId || owners.has(reply.authorId) || reply.author?.isAIAgent !== false ||
      !isOptionOneReply(reply.content ?? '')) return null
  const newest = comments
    .map(comment => ({ comment, match: REQUEST_LINE.exec(comment.content ?? '') }))
    .filter(({ match }) => match)
    .sort((a, b) => commentTime(b.comment) - commentTime(a.comment))[0]
  if (!newest?.match || !newest.comment.authorId || newest.comment.author?.isAIAgent !== true) return null
  const sinceCard = (comment: CloudHandoffComment) => commentTime(comment) > commentTime(newest.comment)
  if (!sinceCard(reply) || comments.some(comment => owners.has(comment.authorId ?? '') && sinceCard(comment))) return null
  return { authorId: newest.comment.authorId, prNumber: Number(newest.match[1]), headSha: newest.match[2] }
}

/** ADEV-1717: what the card's agent posts after such a tap: why it did not count, and the card again. */
export function ownerMustApproveCard(input: { prNumber: number; headSha: string }): string {
  return mergeApprovalRequestComment({
    ...input,
    why: '"Land it" didn\'t count this time: only the board\'s owner can approve this merge. ' +
      'Nothing has landed, and the finished work still stands. Here is the card again for the owner. ' +
      'The earlier one says why it needs a person.',
  })
}

/**
 * ADEV-491: is a merge card for this PR's current head open (or approved)? While it is, the ship
 * bot must not send the task back for the failed security review the card asks the owner to
 * overrule: doing so voided ADEV-482's handoff 19 seconds after its card was posted.
 */
export function mergeCardForHead(input: MergeCardInput): boolean {
  return newestMergeCardForHead(input) !== null
}
