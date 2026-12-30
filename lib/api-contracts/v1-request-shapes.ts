import { isValidTaskPriority, MIN_TASK_PRIORITY, MAX_TASK_PRIORITY } from '@/lib/task-priority'
export type { V1CommentUpdateRequest } from '@/lib/api-contracts/shared-schemas'

/**
 * Canonical iOS-facing REQUEST shapes for /api/v1/* write endpoints.
 *
 * The mirror of `v1-ios-shapes.ts`, which does this for responses. That file's
 * reasoning applies in both directions: iOS talks to /api/v1/* directly, and
 * shape drift is silent breakage in production. Responses got the treatment
 * first; requests are the side that has been running untyped. (Task 87e19910.)
 *
 * The concrete bug this prevents
 * ------------------------------
 * `app/api/v1/tasks/[id]/route.ts` PUT is sixty lines of
 *
 *     if (body.x !== undefined) data.x = body.x
 *
 * against an untyped `body` and a `const data: any = {}`. A typo in either name
 * is not a compile error — it is a field that silently never updates, and the
 * request still returns 200. Typing `body` makes the left-hand typo a build
 * failure; typing the Prisma update payload makes the right-hand one fail too.
 *
 * How to use these
 * ----------------
 * At the top of a handler:
 *
 *     const body = (await req.json()) as V1TaskUpdateRequest
 *
 * That is a claim, not a validation — see the note below. It buys compile-time
 * checking of every subsequent `body.field` reference, which is the class of
 * error this task is about.
 *
 * These are NOT validation
 * -----------------------
 * A cast cannot make a client honest. `title` typed as `string` will still be a
 * number at runtime if a caller sends one. These types catch OUR mistakes —
 * misspelled fields, fields that no longer exist, fields we forgot to handle —
 * not theirs. Where a value must be checked at runtime (ids, enums, numeric
 * bounds), the handler still has to check it, and several already do.
 *
 * Optionality means "may be omitted", and omission means "leave unchanged"
 * across every one of these PATCH-style bodies. That is why every field is
 * optional and why `null` is spelled out wherever it is a meaningful value
 * rather than an absence — `assigneeId: string | null` genuinely means "set an
 * assignee, or unassign", and collapsing that to `string | undefined` would
 * lose the ability to clear it.
 */

// ── Tasks ─────────────────────────────────────────────────────────────

/**
 * PUT /api/v1/tasks/:id
 *
 * Every field is optional: absent means "do not touch". The nulls are load
 * bearing and each means something different from absence.
 *
 * MOBILE CLEARS WITH `''`, NOT `null` — do not "tidy" that away.
 * -------------------------------------------------------------
 * iOS cannot send null on these. `UpdateTaskRequest.encode(to:)` is
 * `encodeIfPresent` throughout, so a nil optional is OMITTED — that is how the
 * client says "leave unchanged". To CLEAR a field it sends an empty string.
 *
 * So `'' | null` is the accepted set for every clearable field below, and the
 * route honours both today. If someone reads this file, decides the
 * empty-string case is sloppiness and tightens the route to null-only, iOS
 * silently stops clearing due dates, unassigning, and promoting subtasks: no
 * error, the write just does nothing, and it reads as a client bug.
 * (Task 1e53501f; the client half is pinned by V1RequestShapeContractTests.)
 *
 * TWO OF THE THREE ARE EXPLICIT, ONE IS INCIDENTAL — the incidental one is the
 * fragile one:
 *
 *     dueDateTime    `=== '' || === null`   explicit, hard to remove by accident
 *     parentTaskId   `=== null || === ''`   explicit
 *     assigneeId     `body.assigneeId || null`   INCIDENTAL
 *
 * `assigneeId` only works because `||` treats `''` as falsy. Changing it to
 * `??` — the usual "modernise this" edit, and correct-looking in isolation —
 * would keep null working and break empty string, which is the only form iOS
 * can send. tests/api/v1-task-update-clearing.test.ts pins all three.
 */
export interface V1TaskUpdateRequest {
  /**
   * Which agent is making this update, for the system activity line it emits
   * (AWTD-974). Same field and same rules as `POST /tasks/:id/comments`: it
   * must name a real AI-agent user, an agent-bound credential overrides it,
   * and a legacy MCP caller may not send it at all.
   */
  aiAgentId?: string

  title?: string
  description?: string
  priority?: number
  completed?: boolean

  /**
   * ISO 8601, or `null`/`''` to clear the due date — clearing also forces
   * `isAllDay` back to false, since an all-day flag on no date is meaningless.
   */
  dueDateTime?: string | null
  /**
   * Sent alongside `dueDateTime` it decides whether the time is truncated to
   * UTC midnight; sent alone it just flips the flag.
   */
  isAllDay?: boolean

  /**
   * ISO 8601, or `null`/`''` to clear. A new time re-arms the reminder. Ignored
   * until AWTD-1038, so the response undid a device's snooze.
   */
  reminderTime?: string | null
  reminderType?: string | null

  isPrivate?: boolean
  repeating?: string | null
  repeatingData?: Record<string, unknown> | null
  repeatFrom?: string | null

  /**
   * `null` OR `''` unassigns — see the mobile-clears note above; iOS sends `''`.
   * Membership is validated server-side against the task's lists.
   */
  assigneeId?: string | null

  /**
   * Everyone assigned, primary first (AWTD-1190). Replaces the whole list;
   * `assigneeId` alone replaces only the first entry and keeps the rest. More
   * than one is accepted only where `list.supports.multipleAssignees`.
   */
  assigneeIds?: string[]

  timerDuration?: number | null
  lastTimerValue?: number | null

  /** `null` or `''` promotes a subtask to top level. Cycles are rejected server-side. */
  /** `null` or `''` promotes the task to top-level. Cycles are rejected server-side. */
  parentTaskId?: string | null

  /** Full replacement, not a delta. Access to every id is validated before connecting. */
  listIds?: string[]

  /** Board-column semantics; see the status handling in the route. */
  statusRole?: string | null
  /**
   * Moving into Waiting clears the assignee unless this is true (Jon, 2026-11-12). Additive: an
   * old client that omits it gets the default.
   */
  keepAssignee?: boolean
  /** Attach this task (id or identifier) as a blocker in the same write: "waiting on…". */
  waitOnTaskId?: string | null
  /** Close as not done: completes an open task on its own. `completed: false` wins and drops it (ADEV-1543). */
  closedReason?: string | null

  /**
   * Completion provenance. All three were ACCEPTED by the route and missing
   * from this interface until typing the handler surfaced them (task 87e19910)
   * — the gap this file exists to prevent, found in this file's own subject.
   *
   * `completedAt` backdates the completion; omitted, the server stamps now.
   * `completedSource` records which surface completed it (astrid | google |
   * github | apple), defaulting to 'astrid'. Both are ignored unless the same
   * request also sets `completed: true`; uncompleting clears them.
   */
  completedAt?: string | null
  completedSource?: string | null
  /**
   * The client's local date at completion time, used to decide which day a
   * recurring task rolls to. Distinct from `completedAt`: a user completing at
   * 11pm in their zone may be on the next UTC day already.
   */
  localCompletionDate?: string | null
  /**
   * The client's IANA time zone at completion (`America/Los_Angeles`), AWTD-1063. When the server
   * rolls a TIMED repeating task forward, it steps on this zone's calendar, as iOS does, so 9am
   * stays 9am across a daylight-saving change and "the third Tuesday" is the person's Tuesday.
   * Absent, or a name the server does not know: UTC's calendar, the server's old answer.
   */
  timeZone?: string | null

  /**
   * How many occurrences of a repeating series have been completed (AWTD-1035).
   * iOS, the Mac and astrid-core roll a repeating task forward ON THE DEVICE
   * and send the new date with `completed: false`, so the server's own roll —
   * the only thing that ever incremented this — never runs for them, and a
   * series set to end after N occurrences repeated forever. They send the count
   * they computed instead. A non-negative integer; not clearable, so no null.
   * Ignored when the same request makes the server roll (`completed: true` on
   * a repeating task): that path increments the count itself.
   */
  occurrenceCount?: number
}

/**
 * POST /api/v1/tasks
 *
 * Field set read off the handler, and it is NARROWER than the update shape in
 * two ways worth stating rather than leaving to be discovered:
 *
 * - `completed` is accepted on PUT but IGNORED here — create hardcodes
 *   `completed: false`. Declaring it would invite a client to send it and
 *   expect it to stick.
 * - `repeatingData` and `repeatFrom` used to be in that same sentence. They
 *   are honoured here now (task ee44bc35): ignoring them made a repeating task
 *   impossible to create in one call, and docs/FIXALL_WORKFLOW.md names an
 *   Astrid task with a date and a repeat as the sanctioned alternative to a
 *   cron — so the create surface could not produce the thing agents are told
 *   to use.
 * - `when` exists only here — a legacy alias older clients still send, treated
 *   as an all-day date at UTC midnight.
 */
export interface V1TaskCreateRequest {
  title: string
  description?: string
  priority?: number
  dueDateTime?: string | null
  /**
   * Legacy alias for `dueDateTime`, still sent by older clients. Always
   * interpreted as all-day and truncated to UTC midnight, and only consulted
   * when `dueDateTime` is absent.
   */
  when?: string | null
  isAllDay?: boolean
  /** ISO datetime of an explicit reminder. */
  reminderTime?: string | null
  /** `'push'`, `'email'` or `'both'`. */
  reminderType?: string | null
  isPrivate?: boolean
  repeating?: string | null
  /** Custom pattern; read only when `repeating` is `'custom'`, dropped otherwise. */
  repeatingData?: Record<string, unknown> | null
  /**
   * `'DUE_DATE'` or `'COMPLETION_DATE'`. Omitted, the column default
   * (COMPLETION_DATE) stands — which pushes the next occurrence out by however
   * late the run was, so scheduled work generally wants DUE_DATE.
   */
  repeatFrom?: string | null
  assigneeId?: string | null
  parentTaskId?: string | null
  listIds?: string[]
  /**
   * Board column at creation, as a ROLE ("ready" | "doing" | a project's
   * custom role) — matching the update route. Never a list id: the rows
   * behind columns are gone (AWTD-562/Stage D), and a role inside listIds
   * 400s the whole create (task eb7fce2f). Absent means Inbox.
   */
  statusRole?: string | null
  /** Born in Waiting: keep the assignee (default: cleared). */
  keepAssignee?: boolean
  /** Attach this task (id or identifier) as a blocker once created: "waiting on…". */
  waitOnTaskId?: string | null
  /** Offline-retry idempotency key, 8–128 chars. See lib/comment-idempotency.ts. */
  clientRequestId?: string
}

// ── Comments ──────────────────────────────────────────────────────────

/**
 * Mirrors the `CommentType` enum in schema.prisma.
 *
 * A union rather than `string`, for the same reason as V1ListPrivacy: the
 * value reaches a Postgres enum column directly, so a loose type turns a bad
 * request into a Prisma driver error — a 500 where the caller deserved a 400.
 * types/api.ts has carried this union for the legacy route all along; the v1
 * shape file said `string`, and typing the route is what surfaced the gap.
 * (Task 87e19910.)
 */
export type V1CommentType = 'TEXT' | 'MARKDOWN' | 'ATTACHMENT'

export const V1_COMMENT_TYPE_VALUES: readonly V1CommentType[] = ['TEXT', 'MARKDOWN', 'ATTACHMENT']

export function isV1CommentType(value: unknown): value is V1CommentType {
  return typeof value === 'string' && (V1_COMMENT_TYPE_VALUES as readonly string[]).includes(value)
}

/** POST /api/v1/tasks/:id/comments */
export interface V1CommentCreateRequest {
  /**
   * REQUIRED on this route, and present-as-a-string at that — unlike its two
   * siblings. Legacy POST /api/tasks/:id/comments and the v1 chat message
   * route both accept an attachment-only body with `content` absent; this one
   * rejects it with 400 "content must be a string" before the fileId branch is
   * ever reached. Typed accordingly rather than aspirationally: an optional
   * `content` here would describe a request the route does not accept.
   */
  content: string
  type?: V1CommentType
  /** SecureFile id to attach. Only files uploaded by the caller may be linked. */
  fileId?: string
  parentCommentId?: string | null
  aiAgentId?: string
  /** Offline-retry idempotency key, 8–128 chars. */
  clientRequestId?: string
  /** Backdating, used when replaying queued offline writes. */
  createdAt?: string
}

// ── Lists ─────────────────────────────────────────────────────────────

/**
 * Mirrors the `TaskListPrivacy` enum in schema.prisma.
 *
 * Spelled out as a union rather than typed `string`, because these values reach
 * a Postgres enum column directly. Typing it loosely is how POST /api/v1/lists
 * came to accept any string for `privacy` and hand it to Prisma, which rejects
 * it as a driver error — a 500 where the caller deserved a 400. (Task 87e19910.)
 */
export type V1ListPrivacy = 'PRIVATE' | 'SHARED' | 'PUBLIC'

export const V1_LIST_PRIVACY_VALUES: readonly V1ListPrivacy[] = ['PRIVATE', 'SHARED', 'PUBLIC']

export function isV1ListPrivacy(value: unknown): value is V1ListPrivacy {
  return typeof value === 'string' && (V1_LIST_PRIVACY_VALUES as readonly string[]).includes(value)
}

/** PUT /api/v1/lists/:id */
export interface V1ListUpdateRequest {
  name?: string
  description?: string
  color?: string
  imageUrl?: string | null
  privacy?: V1ListPrivacy
  publicListType?: string | null
  sortBy?: string | null
  manualSortOrder?: string[] | null
  showSubtasks?: boolean
  /** Agents claim before working this board (AWTD-1688). Owner/admin only. */
  agentClaimRequired?: boolean
  /**
   * Three-way, not a plain user id: `null` means "whoever creates the task"
   * and the literal `'unassigned'` means nobody. See lib/task-batch-copy.ts,
   * where collapsing those two cost a bug.
   */
  defaultAssigneeId?: string | null
  defaultPriority?: number | null
  defaultRepeating?: string | null
  defaultIsPrivate?: boolean | null
  defaultDueDate?: string | null
  defaultDueTime?: string | null
  isFavorite?: boolean
}

/**
 * POST /api/v1/lists
 *
 * Field set read off the handler rather than assumed — the first draft of this
 * interface listed five fields and the route accepts fourteen, which is the
 * same class of mistake this whole file exists to catch.
 */
export interface V1ListCreateRequest {
  name: string
  description?: string
  color?: string
  imageUrl?: string | null
  privacy?: V1ListPrivacy
  publicListType?: string | null

  /** Same three-way meaning as on update: null = task creator, 'unassigned' = nobody. */
  defaultAssigneeId?: string | null
  defaultPriority?: number | null
  defaultRepeating?: string | null
  defaultIsPrivate?: boolean | null
  defaultDueDate?: string | null

  githubRepositoryId?: string | null
  preferredAiProvider?: string | null

  /** Members to seed the list with, added alongside the owner at creation. */
  memberIds?: string[]
  /** Admins to seed the list with. Somebody named here and as a member is an admin. */
  adminIds?: string[]
  /**
   * People to share the list with, by email (ADEV-1488). An account joins as a member; an address
   * without one is sent an invitation. 429 when that passes the hourly invitation limit.
   */
  memberEmails?: string[]

  /**
   * Create the list inside this project, in the same write (AWTD-1702). The caller
   * must belong to the project (403 `PROJECT_CREATE_FORBIDDEN`); unknown is 404.
   */
  projectId?: string
}

/** POST /api/v1/lists/:id/invite */
export interface V1ListInviteRequest {
  email: string
  /** Only these two are grantable by invitation — see lib/list-invite.ts. */
  role: 'admin' | 'member'
  message?: string
}

/** POST /api/v1/lists/:id/copy */
export interface V1ListCopyRequest {
  includeTasks?: boolean
  newName?: string
  /** Keep the original assignees rather than reassigning to the copier. */
  preserveTaskAssignees?: boolean
  /** Default true. `false` brings the tasks across unassigned. */
  assignToUser?: boolean
}

// ── Copy ──────────────────────────────────────────────────────────────

/** POST /api/v1/tasks/:id/copy — single target. */
export interface V1TaskCopyRequest {
  targetListId?: string
  preserveDueDate?: boolean
  preserveAssignee?: boolean
  includeComments?: boolean
}

/** POST /api/v1/tasks/copy — one task into several lists. */
export interface V1TaskBatchCopyRequest {
  taskId: string
  targetListIds: string[]
  /**
   * Explicitly provided assigneeId wins over the target list's default,
   * INCLUDING an explicit `null`. Distinguishing "sent null" from "omitted" is
   * the whole reason lib/task-batch-copy.ts takes a separate `assigneeProvided`
   * flag rather than testing this for null.
   */
  assigneeId?: string | null
}

/**
 * Validate the scalar TYPES on a task update body (task 87e19910).
 *
 * PUT /api/v1/tasks/:id copied request fields into `const data: any = {}`
 * behind only an `!== undefined` check, so `priority: "high"` handed Prisma a
 * string for an Int column and the caller got a 500 for a plainly bad request.
 * Same shape as the enum bugs fixed earlier under this task, except these
 * columns are scalars, so the driver raises a validation error rather than an
 * invalid-enum-value one. Indistinguishable from the caller's side.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO: it checks types, not business rules.
 * Membership for `assigneeId`, cycle detection for `parentTaskId` and access
 * for `listIds` are all validated later in the route against data this
 * function cannot see. Returning ok here means "the shape is sane", not
 * "the write is allowed".
 *
 * THE EMPTY STRING IS A VALUE, NOT A TYPE ERROR. iOS clears fields with `''`
 * because its encoder omits nil optionals (task 1e53501f). Rejecting `''` for
 * being empty would silently break clearing on mobile, so the only thing
 * checked here is that it IS a string.
 */
export type V1ValidationResult =
  | { ok: true }
  | { ok: false; error: string }

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

export function validateV1TaskUpdate(body: unknown): V1ValidationResult {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'body must be an object' }
  const b = body as Record<string, unknown>

  const wrong = (field: string, expected: string) => ({
    ok: false as const,
    error: `${field} must be ${expected}`,
  })

  for (const f of ['title', 'description'] as const) {
    if (b[f] !== undefined && typeof b[f] !== 'string') return wrong(f, 'a string')
  }
  for (const f of ['completed', 'isAllDay', 'isPrivate', 'keepAssignee'] as const) {
    if (b[f] !== undefined && typeof b[f] !== 'boolean') return wrong(f, 'a boolean')
  }
  // The RANGE, not just the type. `priority: 999` used to pass this line and
  // land in the Int column, where it renders as nothing any designer chose —
  // while the same body sent through MCP was rejected (task 17fea642).
  if (b.priority !== undefined && !isValidTaskPriority(b.priority)) {
    return wrong('priority', `an integer from ${MIN_TASK_PRIORITY} to ${MAX_TASK_PRIORITY}`)
  }
  if (
    b.occurrenceCount !== undefined &&
    !(Number.isInteger(b.occurrenceCount) && (b.occurrenceCount as number) >= 0)
  ) {
    return wrong('occurrenceCount', 'a non-negative integer')
  }

  for (const f of ['timerDuration', 'lastTimerValue'] as const) {
    if (b[f] !== undefined && b[f] !== null && !isFiniteNumber(b[f])) return wrong(f, 'a number or null')
  }
  for (const f of ['repeating', 'repeatFrom', 'assigneeId', 'parentTaskId', 'statusRole', 'closedReason', 'reminderType', 'waitOnTaskId'] as const) {
    if (b[f] !== undefined && b[f] !== null && typeof b[f] !== 'string') return wrong(f, 'a string or null')
  }

  if (b.dueDateTime !== undefined && b.dueDateTime !== null) {
    if (typeof b.dueDateTime !== 'string') return wrong('dueDateTime', 'an ISO 8601 string or null')
    // '' is the mobile clear, handled by the route — not a parse candidate.
    if (b.dueDateTime !== '' && Number.isNaN(new Date(b.dueDateTime).getTime())) {
      // new Date('garbage') yields Invalid Date rather than throwing, which is
      // how an unparseable value reached the driver instead of being rejected.
      return { ok: false, error: 'dueDateTime must be a valid ISO 8601 date' }
    }
  }

  // Same Invalid Date trap as dueDateTime — these also reach `new Date()`.
  for (const f of ['completedAt', 'reminderTime'] as const) {
    if (b[f] !== undefined && b[f] !== null) {
      if (typeof b[f] !== 'string') return wrong(f, 'an ISO 8601 string or null')
      if (b[f] !== '' && Number.isNaN(new Date(b[f] as string).getTime())) {
        return { ok: false, error: `${f} must be a valid ISO 8601 date` }
      }
    }
  }
  for (const f of ['completedSource', 'localCompletionDate', 'timeZone'] as const) {
    if (b[f] !== undefined && b[f] !== null && typeof b[f] !== 'string') return wrong(f, 'a string or null')
  }

  if (b.listIds !== undefined) {
    if (!Array.isArray(b.listIds) || b.listIds.some(v => typeof v !== 'string')) {
      return wrong('listIds', 'an array of strings')
    }
  }

  return { ok: true }
}
