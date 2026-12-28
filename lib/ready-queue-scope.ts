/**
 * Which Ready tasks an autonomous loop may take.
 *
 * `Ready` means "this is actionable". It does not mean "this is unclaimed", and
 * the two came apart the moment tasks started being assigned: a loop that works
 * everything in Ready will redo work a person is already doing, or write a
 * second fix for something Jon has half-finished.
 *
 * So the queue needs both conditions — on this board with the Ready STATUS, AND
 * either unassigned or explicitly handed to this exact harness identity. This
 * module owns both predicates.
 *
 * Lives in lib/ rather than inside scripts/ready-tasks.ts because that script
 * calls main() at import, so the rules could not otherwise be tested without
 * firing a network request.
 */

import {
  AGENT_MAILBOXES,
  agentEmail,
} from '@/lib/brand/agent-emails'
import { HARNESS_AGENTS } from '@/lib/ai/harness-agents'
// The role lives with the states it belongs to. A second copy here would drift
// silently: a wrong role matches nothing and reads as an empty queue.
import { DOING_STATUS_ROLE, READY_STATUS_ROLE } from '@/lib/task-status'

export const FIXALL_HARNESS_MAILBOXES: Record<string, string> = {
  'claude-code': AGENT_MAILBOXES.claude,
  'github-copilot': AGENT_MAILBOXES.copilot,
  'astrid-server': AGENT_MAILBOXES.astrid,
  // Every local harness answers to its own selector (AWTD-937). Absent here,
  // `--harness muse` would match no mailbox and the queue would come back
  // EMPTY rather than erroring, so the loop reports "nothing to do" forever.
  ...Object.fromEntries(
    HARNESS_AGENTS.map((agent) => [agent.harnessSelector, agent.mailbox]),
  ),
}

export type FixallHarness = string
export type ReadyQueueBoard = 'web' | 'ios' | 'windows' | 'android'

export const READY_QUEUE_BOARDS: readonly ReadyQueueBoard[] = ['web', 'ios', 'windows', 'android']

type ReadyQueueEnvironment = Record<string, string | undefined>

export interface ReadyQueueOptions {
  listId?: string
  board: ReadyQueueBoard
  harness: FixallHarness
  /** Accepted for old callers; ready-tasks.ts is read-only, so it changes nothing. */
  dryRun: boolean
  /** Emit a stable machine-readable queue instead of presentation text. */
  format: 'human' | 'json'
}

function parseHarness(value: string | undefined): FixallHarness {
  const normalized = value?.trim().toLowerCase()
  if (!normalized) {
    throw new Error(
      'Fixall harness is required. Pass --harness <name> or set ASTRID_FIXALL_HARNESS.',
    )
  }
  if (!(normalized in FIXALL_HARNESS_MAILBOXES)) {
    throw new Error(
      `Unknown harness "${value}". Expected one of: ${Object.keys(FIXALL_HARNESS_MAILBOXES).join(', ')}`,
    )
  }
  return normalized as FixallHarness
}

/**
 * Parse the portable queue selector contract.
 *
 * The board alone has a backward-compatible default. Identity never does: a
 * missing or misspelled harness must stop rather than claim another harness's
 * assignments. A CLI selector overrides the environment for scheduled jobs
 * that deliberately run multiple harnesses.
 */
export function resolveReadyQueueOptions(
  argv: string[],
  env: ReadyQueueEnvironment,
): ReadyQueueOptions {
  let board: ReadyQueueBoard = 'web'
  let boardSeen = false
  let listId: string | undefined
  let cliHarness: string | undefined
  let dryRun = false
  let format: ReadyQueueOptions['format'] = 'human'

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--list') {
      const value = argv[++index]
      if (!value || value.startsWith('--')) throw new Error('--list requires a value')
      listId = value
      continue
    }
    if (arg === '--dry-run') {
      dryRun = true
      continue
    }
    if (arg === '--json') {
      format = 'json'
      continue
    }
    if (arg === '--harness') {
      const value = argv[index + 1]
      if (!value || value.startsWith('--')) {
        throw new Error('--harness requires a value')
      }
      cliHarness = value
      index += 1
      continue
    }
    if (arg.startsWith('--harness=')) {
      cliHarness = arg.slice('--harness='.length)
      continue
    }
    if (arg.startsWith('--')) {
      throw new Error(`Unknown option "${arg}"`)
    }
    if (boardSeen) {
      throw new Error(`Unexpected argument "${arg}"`)
    }
    if (!READY_QUEUE_BOARDS.includes(arg as ReadyQueueBoard)) {
      throw new Error(
        `Unknown board "${arg}". Expected one of: ${READY_QUEUE_BOARDS.join(', ')}`,
      )
    }
    board = arg as ReadyQueueBoard
    boardSeen = true
  }

  return {
    board,
    harness: parseHarness(cliHarness ?? env.ASTRID_FIXALL_HARNESS),
    dryRun,
    format,
    ...(listId ? { listId } : {}),
  }
}

export interface StatusRoleTask {
  statusRole?: string | null
  completed?: boolean | null
}

/**
 * Is this task in the Ready column? A ROLE on the task, not a list id.
 *
 * AWTD-562 moved board status off `listType: 'status'` membership and onto
 * `Task.statusRole`, because the list model could not be per-user and shared at
 * the same time. The queue read the lists for a while afterwards, which made it
 * a shadow of the real state in both directions: a task Jon marked Ready in the
 * app — which writes only the field — never appeared, and a task still holding a
 * legacy `Ready` membership stayed queued after it had moved on.
 *
 * Exact match on the default role, so a project's custom state that merely reads
 * as ready ("ready-for-review") stays on its own board rather than being swept
 * into an autonomous loop.
 *
 * Completed is checked even though the server nulls the status on completion and
 * the queue asks for open tasks anyway: it is the one condition where a stale
 * value would mean re-doing finished work, and the invariant is worth stating
 * where the queue can see it.
 */
export function hasReadyStatus(task: StatusRoleTask): boolean {
  if (task.completed) return false
  return (task.statusRole ?? '').trim().toLowerCase() === READY_STATUS_ROLE
}

/**
 * May a queue take a task in this status — when Ready is not required (AWTD-871)?
 *
 * `Ready` is a BOARD state, and the board is a Project-Mode-shaped feature. Someone
 * who never opens one never sets a status, so every task they hand their agent is
 * `statusRole: null`, and a queue that requires Ready answers `empty: true` on every
 * poll forever. The only advice it could offer them was "go and use the feature you
 * do not use".
 *
 * So the requirement is relaxable by exactly one notch: with `requireReady: false`
 * the ABSENCE of a status stops disqualifying a task. A status that IS set keeps
 * meaning what it says —
 *
 *   - `waiting` is a task paused on a named condition. It is the brake a scheduled
 *     loop depends on; if relaxing Ready also swept up Waiting, a blocked task would
 *     be re-read every run forever, which is the no-op loop the lane exists to stop.
 *   - `doing` is a task somebody — a person, or a peer session — is on right now.
 *   - a project's custom state belongs to that project's workflow, for the same
 *     reason `hasReadyStatus` matches the default role exactly: a state that merely
 *     READS as ready ("ready-for-review") is not this queue's to claim.
 *
 * So this is deliberately NOT "any status except waiting and doing". An unknown role
 * is somebody's deliberate choice; only nothing at all is an absence of one.
 */
export function isQueueableStatusRole(
  statusRole: string | null | undefined,
  requireReady: boolean,
): boolean {
  const role = (statusRole ?? '').trim().toLowerCase()
  if (role === READY_STATUS_ROLE) return true
  return !requireReady && role === ''
}

/**
 * A task that may carry a date.
 *
 * `dueDateTime` is the single date field the API returns; `isAllDay` says whether the time
 * within it means anything. An all-day task carries midnight, so it becomes workable at the
 * start of its day, which is what "don't start until the date" means.
 */
export interface SchedulableTask {
  dueDateTime?: string | null
  isAllDay?: boolean | null
}

/**
 * May the loop START this task yet?
 *
 * Jon, 2026-08-19: "If a task has a date don't start until the date or time of the task.
 * Therefore we can have fixall respond to recurring tasks and track them in Astrid."
 *
 * RECURRENCE NEEDS NOTHING ELSE. Completing a repeating task rolls it forward to its next
 * occurrence — that is `RepeatingTaskCalculator`'s job and it already happens — and this rule
 * then holds the task until that moment arrives. So "check recurring tasks" and "respect the
 * date" are one rule seen twice: a recurring chore lands back in the queue by itself, on its
 * own schedule, tracked in Astrid rather than in a cron file no one can see.
 *
 * A task with NO date is workable now, which is every task the loop has taken until today.
 *
 * An UNREADABLE date is treated as no date rather than as "never". Stranding a task on a value
 * nobody can see would look exactly like an empty queue, every run, with nothing saying why —
 * and silence is the failure mode this whole script is written against.
 */
export function isDueToStart(task: SchedulableTask, now: Date): boolean {
  const due = parseDue(task.dueDateTime)
  if (!due) return true
  return due.getTime() <= now.getTime()
}

/**
 * When a held task becomes workable, for the skipped-with-a-reason line. Empty when the task
 * carries no date, so callers can print it unconditionally.
 */
export function describeSchedule(task: SchedulableTask, now: Date): string {
  const due = parseDue(task.dueDateTime)
  if (!due || due.getTime() <= now.getTime()) return ''
  return task.isAllDay
    ? due.toISOString().slice(0, 10)
    : due.toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
}

function parseDue(value: string | null | undefined): Date | null {
  if (!value) return null
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

export interface AssignableTask {
  assigneeId?: string | null
  assignee?: { email?: string | null; name?: string | null } | null
}

/**
 * May an autonomous loop take this task?
 *
 * ONLY when it is unassigned or assigned to the agent.
 *
 * Still deliberately conservative about missing data: `assignee` may be absent,
 * null, or present without an email depending on how the task was serialised.
 * A malformed assignment that cannot be confirmed reads as somebody else's —
 * claiming on a guess costs duplicated work, skipping costs one line of output
 * saying why.
 */
export function isClaimableByAgent(
  task: AssignableTask,
  harness: FixallHarness | string,
): boolean {
  if (!task.assigneeId) return true

  const email = task.assignee?.email
  if (!email) return false

  const mailbox = FIXALL_HARNESS_MAILBOXES[parseHarness(harness)]
  return email.toLowerCase() === agentEmail(mailbox).toLowerCase()
}

/**
 * Human-readable owner, for explaining why a task was skipped.
 *
 * "unassigned" is now the COMMON skip, not an edge case, so it says so. Printing
 * `unknown` for it read as a data problem and sent a reader looking for a bug that
 * was not there — the task simply had not been handed over yet.
 */
export function describeAssignee(task: AssignableTask): string {
  if (!task.assigneeId) return 'unassigned'
  return task.assignee?.name || task.assignee?.email || task.assigneeId || 'unknown'
}

/**
 * ── Comment markers the agent workflow still reads ───────────────────────────
 *
 * The Waiting lane's rules are astrid-core's (`crates/astrid-rules` waiting.rs),
 * and the server enforces them: a task is in Waiting only while it waits on a
 * DATE (`dueDateTime`) or an incomplete BLOCKING TASK (TaskDependency rows), and
 * the server's settle job wakes it. Nothing here moves a task between lanes.
 *
 * What remains is reading markers out of comments:
 *
 *   - `AWAITING-DEPLOY: <commit sha>` (AWTD-1278): finished work that stays in
 *     Doing (or a board's optional Testing column) until production serves the
 *     commit; scripts/land-and-deploy.ts completes it.
 *   - `BLOCKED-BY: <task-id>` / `BLOCKED-ON: <condition>`: legacy prose markers.
 *     They are no longer a wait condition — a real blocker or a recheck date is —
 *     and are parsed only so `classifyWaitingTask` keeps its old inputs.
 *
 * The latest marker-bearing comment wins wholesale: updating a marker is "post
 * a new comment", and a comment with no markers changes nothing.
 */

/** The lanes finished work waits for its deploy in (R6): Doing, or the optional Testing preset. */
export const AWAITING_DEPLOY_STATUS_ROLES: readonly string[] = [
  DOING_STATUS_ROLE,
  // astrid-core `boardPresets` role for the optional "Testing" column (R7). A
  // board without that column simply never has a task in it.
  'testing',
]

/** Is this an open task in a lane where finished work waits for its deploy? */
export function isAwaitingDeployLane(task: StatusRoleTask): boolean {
  if (task.completed) return false
  return AWAITING_DEPLOY_STATUS_ROLES.includes((task.statusRole ?? '').trim().toLowerCase())
}

export interface BlockedConditions {
  /** Task ids this task waits on; empty when none. */
  blockedBy: string[]
  /** External condition to re-verify, or null. */
  blockedOn: string | null
  /** Commit production must serve before the task is done, or null. */
  awaitingDeploy: string | null
}

const BLOCKED_BY_LINE = /^\s*blocked-by:\s*(\S+)\s*$/i
const BLOCKED_ON_LINE = /^\s*blocked-on:\s*(.+?)\s*$/i
// A sha, not prose: the runner checks it against what production serves.
const AWAITING_DEPLOY_LINE = /^\s*awaiting-deploy:\s*([0-9a-f]{7,40})\b/i

/** Parse the CURRENT conditions from a task's comments (latest marker comment wins). */
export function parseBlockedConditions(
  comments: Array<{ content?: string | null; createdAt?: string | Date | null }>,
): BlockedConditions {
  const empty: BlockedConditions = { blockedBy: [], blockedOn: null, awaitingDeploy: null }

  const dated = [...comments].sort(
    (a, b) => new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime(),
  )

  for (let index = dated.length - 1; index >= 0; index -= 1) {
    const lines = (dated[index].content ?? '').split('\n')
    const blockedBy: string[] = []
    let blockedOn: string | null = null
    let awaitingDeploy: string | null = null
    for (const line of lines) {
      const by = BLOCKED_BY_LINE.exec(line)
      if (by) blockedBy.push(by[1])
      const on = BLOCKED_ON_LINE.exec(line)
      if (on) blockedOn = on[1]
      const deploy = AWAITING_DEPLOY_LINE.exec(line)
      if (deploy) awaitingDeploy = deploy[1].toLowerCase()
    }
    if (blockedBy.length > 0 || blockedOn !== null || awaitingDeploy !== null) {
      return { blockedBy, blockedOn, awaitingDeploy }
    }
  }

  return empty
}

/**
 * A comment carries two timestamps, and the watermark is the later of them.
 *
 * `updatedAt` matters because editing a comment is how a condition gets
 * revised: a watermark drawn from `createdAt` alone would let an edited
 * comment slip under a claim that was already made against it.
 *
 * Lives here rather than in `scripts/ready-tasks.ts`, where it was private,
 * because two callers now need the same rule — the Waiting sweep and the
 * attention inbox (AWTD-963). A rule written twice is a rule that disagrees
 * with itself.
 */
export interface TimestampedComment {
  createdAt?: string | Date | null
  updatedAt?: string | Date | null
}

function toIso(value: string | Date | null | undefined): string | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

/** The newest timestamp across a set of comments, or null when there are none. */
export function latestCommentWatermark(comments: TimestampedComment[]): string | null {
  const timestamps = comments
    .flatMap(comment => [toIso(comment.createdAt), toIso(comment.updatedAt)])
    .filter((value): value is string => value !== null)
    .sort()
  return timestamps.at(-1) ?? null
}

/**
 * ── The attention inbox (AWTD-963) ───────────────────────────────────────────
 *
 * Does this task have something said to the agent that the agent has not
 * answered?
 *
 * The contract reads "the newest comment is from a human AND newer than the
 * agent's own last comment", which is ONE condition rather than two: if the
 * newest comment is a human's, it is by construction newer than every comment
 * the agent has made. So the rule is just — whose is the newest comment.
 *
 * SYSTEM EVENTS ARE NOT COMMENTS for this purpose. "Jon Paris marked this as
 * complete" and reassignment notices carry `authorId: null`, and if one of them
 * counted as "the newest", then reassigning a task after asking a question
 * would bury the question — permanently, since nothing would ever push it back
 * to the top. Callers pass only authored comments; this asserts it rather than
 * assuming it, because the cost of being wrong is silence.
 */
export interface AuthoredComment extends TimestampedComment {
  authorId?: string | null
  author?: { id?: string | null; isAIAgent?: boolean | null } | null
  /** Read only for another agent's comment: is it a recorded question (AWTD-1695)? */
  content?: string | null
}

/**
 * The mailbox a comment's `AGENT-HANDBACK: <mailbox>` line names: the agent that asked, and is
 * waiting for the answer. Null when the comment carries no such line.
 */
export function handbackMailboxOf(content: string | null | undefined): string | null {
  const match = (content ?? '').match(/^\s*AGENT-HANDBACK:\s*(\S+)\s*$/m)
  return match ? match[1].toLowerCase() : null
}

export function awaitsAgentReply(input: {
  /** The newest AUTHORED comment on the task, or null when there is none. */
  comment: AuthoredComment | null | undefined
  /** When the task was completed, or null if it is still open. */
  completedAt?: Date | string | null
  /**
   * The agent reading (AWTD-1695). With it, another agent's RECORDED QUESTION (a comment that
   * carries an `AGENT-HANDBACK:` line) is this agent's to answer too. Without it, as before, only
   * a person's comment is.
   */
  readerId?: string | null
}): boolean {
  const { comment, completedAt, readerId } = input
  if (!comment) return false
  // A system event is nobody's question.
  if (!comment.authorId) return false
  // "From a human". Another agent's comment is not this loop's to answer unless
  // it is a recorded question, and the agent's own comment is the answer.
  if (comment.author?.isAIAgent === true) {
    if (!readerId || comment.authorId === readerId) return false
    if (!handbackMailboxOf(comment.content)) return false
  }

  // On a COMPLETED task, the newest comment is usually the loop's own
  // completion report — and it is attributed to a PERSON, because the OAuth
  // client the loop writes through is owned by one (AWTD-970). So "from a
  // human" cannot distinguish a question from the record of the work, and the
  // first production read of this inbox returned 59 completion reports and
  // zero real items (AWTD-969).
  //
  // Time can distinguish them. A comment at or before completion is the record
  // of the work; one after it is somebody reacting to finished work, which is
  // the case the inbox exists for.
  const completed = toDate(completedAt)
  if (!completed) return true

  // The later of createdAt/updatedAt, because editing a comment is how a
  // question gets revised — the same reason latestCommentWatermark exists.
  const said = latestCommentWatermark([comment])
  // Unreadable or missing timestamps surface rather than hide: showing a few
  // extra is recoverable, going silent on a real question is not.
  if (!said) return true

  return new Date(said).getTime() > completed.getTime()
}

function toDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

export type WaitingDisposition =
  /** Has BLOCKED-BY blockers — check their completion before anything else. */
  | 'check-blockers'
  /** Future date — parked quietly until it arrives. */
  | 'hold'
  /** External condition due for re-verification by the agent. Never auto-promotes. */
  | 'recheck'
  /** Date arrived (or blockers cleared) and nothing else holds it — back to Ready. */
  | 'promote'
  /** No date, no blockers, no condition: nothing will ever wake it. Triage it. */
  | 'review'
  /** Finished, waiting for production to serve it — the runner completes it (AWTD-1278). */
  | 'awaiting-deploy'

/**
 * @deprecated Superseded by astrid-core's `waitingSettle` rule, which the
 * server's settle job runs for every board. Kept only while lib/task-dependencies.ts
 * (the blocker gate) still calls it; no agent script uses it any more.
 *
 * What should the loop do with one claimable Waiting task this run?
 *
 * Order matters: blockers are checked before the date because a blocked task's
 * date (if any) is a recheck cadence, not a start time — and a future date
 * outranks an external condition because the date IS that condition's recheck
 * schedule.
 */
export function classifyWaitingTask(input: {
  dueDateTime: string | null | undefined
  now: Date
  blockedBy: string[]
  blockedOn: string | null
  awaitingDeploy?: string | null
}): WaitingDisposition {
  if (input.blockedBy.length > 0) return 'check-blockers'
  // Nothing for an agent to do, whatever the date: the runner watches production.
  if (input.awaitingDeploy) return 'awaiting-deploy'
  const dueToStart = isDueToStart({ dueDateTime: input.dueDateTime }, input.now)
  if (!dueToStart) return 'hold'
  if (input.blockedOn) return 'recheck'
  if (input.dueDateTime) return 'promote'
  return 'review'
}
