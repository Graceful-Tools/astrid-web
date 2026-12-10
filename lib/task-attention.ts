/**
 * Stuck task escalation (docs/specs/STUCK_TASK_ESCALATION.md).
 *
 * A board says "this needs a person" with its Inbox: waiting on a person is the Inbox, assigned
 * to that person (astrid-core Waiting rule R4). An agent's question gets there by `handBack`.
 * This module covers the task nobody asked about: one that keeps failing. Instead of going round
 * Ready and Doing again it is moved to the Inbox, assigned to the board's escalation target, and
 * carries the reason, so the card can say why it is there.
 *
 * Pure: the I/O is services/task-attention.service.ts and services/agent-claim-lease.service.ts.
 */

/** Why the server put a task in front of a person. */
export const TASK_ATTENTION_REASONS = ['agent_stalled', 'agent_wake_capped', 'agent_question'] as const

export type TaskAttentionReason = (typeof TASK_ATTENTION_REASONS)[number]

export function isTaskAttentionReason(value: unknown): value is TaskAttentionReason {
  return typeof value === 'string' && (TASK_ATTENTION_REASONS as readonly string[]).includes(value)
}

/**
 * How many claim leases in a row may expire before the task stops going back to Ready. The
 * first expiry is a dead worker and another worker retries; the second without a person's word
 * in between is a task that does not work, and a third attempt would only spend more.
 */
export const STALLED_LEASE_LIMIT = 2

/** Every expired-lease comment starts with this; claim-next reads it (ADEV-310). */
export const EXPIRED_LEASE_MARKER = '🔁 Returned to Ready: the agent that claimed this task sent no heartbeat'

/** Every escalation comment starts with this. It also ends a run of expiries: the count starts again. */
export const ESCALATION_MARKER = '🙋 Moved to the Inbox'

export interface AttentionComment {
  content?: string | null
  createdAt: Date | string
  authorId?: string | null
  author?: { isAIAgent?: boolean | null } | null
}

/**
 * Lease expiries since anyone last stepped in: the expired-lease comments newer than the newest
 * comment a person wrote and the newest escalation. An agent's own comments do not reset the
 * count, because a run that posts its plan and then dies has still died.
 */
export function leaseExpiriesWithoutProgress(comments: readonly AttentionComment[]): number {
  const at = (comment: AttentionComment) => new Date(comment.createdAt).getTime() || 0
  const resets = comments.filter(comment =>
    (comment.authorId && comment.author?.isAIAgent === false) ||
    (comment.content ?? '').startsWith(ESCALATION_MARKER))
  const since = Math.max(0, ...resets.map(at))
  return comments.filter(comment => (comment.content ?? '').startsWith(EXPIRED_LEASE_MARKER) && at(comment) > since).length
}

/** Does this expiry, after `priorExpiries` earlier ones, hand the task to a person? */
export function leaseExpiryEscalates(priorExpiries: number): boolean {
  return priorExpiries + 1 >= STALLED_LEASE_LIMIT
}

export interface AttentionTask {
  completed?: boolean | null
  statusRole?: string | null
  attentionReason?: string | null
  attentionAt?: Date | string | null
}

export interface TaskAttention {
  reason: TaskAttentionReason
  /** ISO timestamp, or null when the row carries none. */
  at: string | null
}

/** The lanes a card can ask for a person in: the Inbox, and Ready for an agent's handover (ADEV-647). */
function asksInLane(statusRole: string | null | undefined): boolean {
  return (statusRole ?? null) === null || statusRole === 'ready'
}

/**
 * The attention a card shows, or null. Answers only for an open Inbox or Ready card (not
 * completed): the fields are cleared when a task moves on, and this guard means a row some other
 * write path moved without clearing them still draws nothing.
 */
export function taskAttention(task: AttentionTask): TaskAttention | null {
  if (task.completed || !asksInLane(task.statusRole)) return null
  if (!isTaskAttentionReason(task.attentionReason)) return null
  const time = task.attentionAt ? new Date(task.attentionAt).getTime() : NaN
  return { reason: task.attentionReason, at: Number.isNaN(time) ? null : new Date(time).toISOString() }
}

/**
 * The write that clears attention when an update ends it: the task gets a status, is completed,
 * or is given to someone else. Empty when the update does none of those or there is nothing to clear.
 */
export function attentionClearFor(
  existing: { attentionReason?: string | null; assigneeId?: string | null },
  data: Record<string, unknown>,
): { attentionReason?: null; attentionAt?: null } {
  if (!existing.attentionReason) return {}
  const has = (key: string) => Object.hasOwn(data, key)
  const leaves =
    (has('statusRole') && (data.statusRole ?? null) !== null) ||
    (has('completed') && data.completed === true) ||
    (has('assigneeId') && (data.assigneeId ?? null) !== (existing.assigneeId ?? null))
  return leaves ? { attentionReason: null, attentionAt: null } : {}
}

/**
 * A hand-back to a person is astrid-core's `handBack` write: no status, assigned to a person. It
 * carries `agent_question`, so the card floats and says why (ADEV-505). An agent's write counts
 * when it lands in the Inbox or Ready with a person (Ready is a merge card's handover, ADEV-647). A person's counts when they give an Inbox task to
 * someone other than themselves and than whoever held it (ADEV-539, "@jon can you help?"); a
 * person parking their own note, or an agent talking to an agent, asked nobody anything. Null
 * when the update is not a hand-back.
 */
export function attentionSetFor(
  data: Record<string, unknown>,
  input: {
    actorIsAgent: boolean
    assigneeIsPerson: boolean
    now?: Date
    /** Needed for a person's write: who made it, and the task as it stood. */
    actorId?: string
    existing?: { statusRole?: string | null; assigneeId?: string | null }
  },
): { attentionReason: 'agent_question'; attentionAt: Date } | null {
  if (!input.assigneeIsPerson) return null
  if (data.completed === true || typeof data.assigneeId !== 'string' || !data.assigneeId) return null
  const set = { attentionReason: 'agent_question' as const, attentionAt: input.now ?? new Date() }
  if (input.actorIsAgent) {
    if (!Object.hasOwn(data, 'statusRole') || !asksInLane(data.statusRole as string | null | undefined)) return null
    return set
  }
  if (!input.existing || !input.actorId) return null
  const role = Object.hasOwn(data, 'statusRole') ? (data.statusRole ?? null) : (input.existing.statusRole ?? null)
  if (role !== null) return null
  if (data.assigneeId === input.actorId || data.assigneeId === (input.existing.assigneeId ?? null)) return null
  return set
}

/**
 * Inbox cards that need the viewer first: attention cards, newest first, ahead of the rest, whose
 * order is kept. Not a sort of the whole column, so the list's own sort still decides everything else.
 */
export function floatAttentionFirst<T extends AttentionTask>(tasks: readonly T[]): T[] {
  const flagged = tasks.filter(task => taskAttention(task))
  if (flagged.length === 0) return [...tasks]
  const when = (task: T) => (task.attentionAt ? new Date(task.attentionAt).getTime() || 0 : 0)
  return [...flagged.sort((a, b) => when(b) - when(a)), ...tasks.filter(task => !taskAttention(task))]
}

/** The note an escalation leaves on the task: why it is in the Inbox, and how to send it back. */
export function escalationComment(reason: TaskAttentionReason, detail: { expiries?: number; lastHeartbeat?: Date | null } = {}): string {
  const back = 'Reply here and send it back to Ready when it is clear what should happen next.'
  if (reason === 'agent_wake_capped') {
    return `${ESCALATION_MARKER}: agents kept waking each other on this task and hit the hourly limit, so it needs a person. ${back}`
  }
  const since = detail.lastHeartbeat ? ` The last heartbeat was at ${detail.lastHeartbeat.toISOString()}.` : ''
  const times = detail.expiries && detail.expiries > 1 ? `${detail.expiries} times in a row` : 'again'
  return `${ESCALATION_MARKER}: the agent working this task stopped ${times} without finishing, so it needs a person.${since} ${back}`
}

/**
 * The first line of a question an agent handed back, trimmed for a notification (ADEV-792).
 * Null when there is nothing to show, so the push falls back to the task's title.
 */
export function questionFirstLine(content: string | null | undefined, max = 140): string | null {
  const line = (content ?? '').split('\n').map(part => part.replace(/^[#>*\s-]+/, '').trim()).find(Boolean)
  if (!line) return null
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}
