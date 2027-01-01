/**
 * The durable job queue's kinds and rules (AWTD-1460).
 *
 * Pure, so the retry policy is table-tested; lib/jobs/queue.ts does the
 * claiming and running. Modelled on lib/github/projects/jobs.ts, which is the
 * same queue specialised for GitHub.
 *
 *   - A kind names one piece of deferred work and its payload shape.
 *   - Backoff doubles from the kind's base to an hour; after the kind's
 *     maxAttempts the job is dead-lettered (done, deadAt set, error kept).
 *   - A claim holds a job for the kind's lock. A drainer killed mid-run (a
 *     frozen Vercel function, a restarted container) leaves the lock to
 *     expire, and the next drain — the minute cron at the latest — runs it.
 */

import type { AIService } from '@/lib/ai/agent-config'

export interface AstridHandoffPayload {
  /** What she is asked. Clients take the mentions out first. */
  userMessage: string
  /**
   * She is not who answers here by default: the message @mentioned her or answered her question.
   * One that does neither would not reach her, so she has to be mentioned again (ADEV-1561).
   */
  mentioned?: boolean
  userId: string
  userName: string
  channelId: string
  listId: string | null
  locale?: string
  /** Where the message was sent from, for someone who saved no zone. IANA name, unchecked. */
  timeZone?: string
  /** The provider powering Astrid here; absent means the person's preferred one. */
  service?: AIService
  /** The reply's unique clientRequestId: a re-run cannot post a second reply. */
  replyClientRequestId: string
}

export interface AstridCommentReplyPayload {
  commentContent: string
  userId: string
  userName: string
  taskId: string
  taskTitle: string
  listId: string | null
}

/** A task's reminder-relevant columns, as JSON (dates are ISO strings after a round trip). */
export interface TaskUpdatedReminderFields {
  id: string
  title: string
  completed: boolean
  assigneeId: string | null
  creatorId: string | null
  dueDateTime: string | Date | null
  reminderTime?: string | Date | null
  reminderType?: string | null
}

/**
 * What one task edit still has to do after its response (AWTD-1462). Each
 * section is present only when the edit has that work; services/
 * task-update-deferred-effects.ts builds and runs it.
 */
export interface TaskUpdatedPayload {
  taskId: string
  actorId: string
  actorType: 'user' | 'agent'
  /** Names this edit. Notification ids derive from it, so a re-run cannot notify twice. */
  editKey: string
  reminders?: { before: TaskUpdatedReminderFields; after: TaskUpdatedReminderFields }
  /** The blocker's completion after the edit; its dependents' lanes follow it. */
  dependents?: { blockerCompleted: boolean }
  notifications?: {
    kinds: string[]
    audience: { assigneeId: string | null; creatorId: string | null; commenterIds: string[] }
    /** The assignee already had a push for this edit, with the agent's question (ADEV-792). */
    assigneePushed?: boolean
  }
  statsUserIds?: string[]
}

/** A hint that an enrolled board has work for a polling agent (AWTD-1556, lib/agent-wake.ts). */
export interface AgentWakePayload {
  listId: string
  /** The agent's mailbox, or `any` for an unassigned Ready task. */
  mailbox: string
  /** The task that triggered the wake. A hint only: the worker reads its own queue. */
  taskId: string
  /**
   * A person's events (AWTD-1556): `ready`, `assigned`, `reply`, `handback-reply`. An agent's
   * (AWTD-1695): `unblocked` (a blocker completed and the waiting task is Ready again),
   * `agent-question` (another agent asked the holder) and `agent-answer` (the asker's answer).
   * `ship` (ADEV-725): a handoff marker or an owner's "1 — Land it" on a merge card. The run it
   * starts finds nothing to claim; its completion runs agent-ship.yml, which lands the handoff.
   * `stalled` (ADEV-1096): Ready work waited 30 minutes with no agent run; the cron's one wake.
   */
  reason: 'ready' | 'assigned' | 'reply' | 'handback-reply' | 'unblocked' | 'agent-question' | 'agent-answer' | 'ship' | 'stalled'
  /** When the event happened, so a run can report its wake latency. */
  eventAt: string
}

/** An estimator service answered 202; poll it until the estimate is ready (ADEV-278). */
export interface EstimatorPollPayload {
  taskId: string
  projectId: string
  /** The service's key in the environment registry. */
  serviceKey: string
  /** The service's own id for the pending estimate. */
  estimateId: string
  requestedById: string
  inputsDigest: string
  /** ISO time the request was accepted; a poll gives up an hour after it. */
  startedAt: string
}

/**
 * A trade-off policy changed (ADEV-281): bring the project's latest estimates to it, one page of
 * tasks per job (services/tradeoff-evaluation.service.ts).
 */
export interface TradeoffReevaluatePayload {
  projectId: string
  /** Set when a list's own override changed: only that list's tasks are walked. */
  listId: string | null
  /** The last task id of the previous page; null for the first. */
  afterTaskId: string | null
}

export interface JobPayloads {
  /** A page of the walk that re-labels estimates after a policy edit. */
  'tradeoff-reevaluate': TradeoffReevaluatePayload
  /** One poll of a slow estimator service (services/task-estimate.service.ts). */
  'estimator-poll': EstimatorPollPayload
  /** Astrid's server-side chat reply, handed off by a client (lib/astrid-handoff.ts). */
  'astrid-handoff': AstridHandoffPayload
  /** Astrid's reply to a comment that @-mentions her (lib/comments/post-comment-side-effects.ts). */
  'astrid-comment-reply': AstridCommentReplyPayload
  /** A task edit's notifications, reminders, stats and dependents (services/task.service.ts). */
  'task-updated': TaskUpdatedPayload
  /** A repository_dispatch nudging an enrolled board's polling worker (lib/agent-wake.ts). */
  'agent-wake': AgentWakePayload
}

export type JobKind = keyof JobPayloads

export interface JobPolicy {
  maxAttempts: number
  /** First retry delay; doubles per attempt, capped at an hour. */
  baseBackoffMs: number
  /** How long a claim is ours before another drainer may take the job. */
  lockMs: number
}

/**
 * The two Astrid kinds run a model call with a tool loop — seconds normally,
 * over a minute when the token window makes it wait — so their lock is long:
 * a second drainer must never start a reply the first is still writing. They
 * get few attempts because the runtime already answers its own failures (a
 * missing key gets a setup prompt, a model error is logged); what a retry is
 * for is a run that was killed before it finished.
 */
export const JOB_POLICIES: Record<JobKind, JobPolicy> = {
  'astrid-handoff': { maxAttempts: 3, baseBackoffMs: 30_000, lockMs: 10 * 60_000 },
  'astrid-comment-reply': { maxAttempts: 3, baseBackoffMs: 30_000, lockMs: 10 * 60_000 },
  // A handful of short statements. Each step guards itself, so a retry is for
  // a run that was killed, and a short lock lets the next drain take it soon.
  'task-updated': { maxAttempts: 5, baseBackoffMs: 30_000, lockMs: 2 * 60_000 },
  // One GitHub call. A wake that arrives late is worth less each minute and the
  // 30-minute cron covers a dead one, so few attempts and a short backoff.
  'agent-wake': { maxAttempts: 3, baseBackoffMs: 30_000, lockMs: 60_000 },
  // Each poll is one short GET; "still running" is a retry, so the first delay is short. The handler
  // gives up after an hour of wall time, which the attempts below roughly match.
  'estimator-poll': { maxAttempts: 12, baseBackoffMs: 15_000, lockMs: 60_000 },
  // A page of local rule calls and updates, no network. A retry is for a run that was killed.
  'tradeoff-reevaluate': { maxAttempts: 5, baseBackoffMs: 30_000, lockMs: 2 * 60_000 },
}

/** An unknown kind (a row from a newer deploy, a typo) still has to back off and die. */
export const DEFAULT_POLICY: JobPolicy = { maxAttempts: 5, baseBackoffMs: 30_000, lockMs: 2 * 60_000 }

export function policyFor(kind: string): JobPolicy {
  return (JOB_POLICIES as Record<string, JobPolicy>)[kind] ?? DEFAULT_POLICY
}

export function backoffMs(kind: string, attempts: number): number {
  return Math.min(policyFor(kind).baseBackoffMs * 2 ** Math.max(0, attempts - 1), 3_600_000)
}

/** How long a finished job is kept for inspection before the hourly purge. */
export const DONE_RETENTION_MS = 7 * 24 * 60 * 60_000
/** Dead jobs are what someone needs to look at; they are kept longer. */
export const DEAD_RETENTION_MS = 30 * 24 * 60 * 60_000
