/**
 * The v1 task wire shape — what `GET /api/v1/tasks/:id` returns under `task`.
 *
 * One definition, used by that route and by the live task events (AWTD-1040).
 * The events used to carry only the lean agent projection, so astrid-core
 * (iOS, Mac, Windows) followed every task event with this GET: one extra
 * request per event, per connected client. Carrying the same shape on the
 * event lets the client apply it and skip the fetch — which is only safe if
 * the two are the same shape by construction, not by two includes kept in step.
 */

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type { V1TaskBlockerIds } from '@/lib/api-contracts/v1-ios-shapes'
import { TASK_COMMENTS_RESPONSE_LIMIT } from '@/lib/task-query-utils'
import { nameTaskAgents } from '@/lib/custom-agents/agent-names'
import { createLogger } from '@/lib/logger'
import { assigneeIdsOf } from '@/lib/task-assignees'
import { taskFieldValuesSelect, v1TaskFieldsPatch } from '@/lib/tasks/v1-task-fields'
import { taskEstimateSelect, v1TaskEstimatePatch, type TaskEstimateRow } from '@/lib/tasks/v1-task-estimate'
import { withTaskRemote } from '@/lib/backends/task-remote'
import { v1TaskWorkingPatch, withoutClaimOrigin, type WorkingRow } from '@/lib/tasks/v1-task-working'
import {
  ASSIGNED_EVENTS_INCLUDE,
  NO_ASSIGNMENT,
  resolveTaskAssignments,
  type TaskAssignment,
} from '@/lib/tasks/task-assigned-by'

const log = createLogger('tasks.v1-task-shape')

export const V1_TASK_READ_INCLUDE = {
  lists: {
    select: {
      // Permission checks resolve OWNER from this; without it a client that
      // merges this shape renders the owner's task read-only (AWTD-1039).
      ownerId: true,
      id: true,
      name: true,
      color: true,
      privacy: true,
      githubRepositoryId: true,
      aiAgentConfiguredBy: true,
      listMembers: {
        select: {
          id: true,
          listId: true,
          userId: true,
          role: true,
        },
      },
    },
  },
  assignee: {
    select: {
      id: true,
      name: true,
      email: true,
      image: true,
      isAIAgent: true,
      aiAgentType: true,
    },
  },
  creator: {
    select: { id: true, name: true, email: true, image: true },
  },
  comments: {
    include: {
      author: {
        select: {
          id: true,
          name: true,
          email: true,
          image: true,
          isAIAgent: true,
        },
      },
      secureFiles: true,
    },
    orderBy: { createdAt: 'desc' as const },
    take: TASK_COMMENTS_RESPONSE_LIMIT,
  },
  attachments: true,
  // Legacy's TASK_FULL_INCLUDE carries these; v1 did not, and web reads
  // them (taskLevelAttachments / CommentSection). A response that drops
  // them does not render fewer attachments — it renders none. (641a7615)
  secureFiles: true,
  // Blocking dependencies as plain id arrays (AWTD-1002). Ids only: the
  // full shapes, with the permission filtering a title needs, are
  // /api/v1/tasks/:id/blockers. A client that has never heard of these
  // fields is unaffected, which is what lets the halves ship apart.
  // `blockingTask.completed` lets the shape drop finished blockers (ADEV-45).
  blockedBy: { select: { blockingTaskId: true, blockingTask: { select: { completed: true } } } },
  blocks: { select: { blockedTaskId: true } },
  // The occurrence chain, spawn mode only (AWTD-1219, §10.2). `previousOccurrenceId`
  // is a scalar and already rides this include; the SUCCESSOR is the reverse
  // relation, and only the server can answer "which task points back at this
  // one" — a client searching its loaded tasks would show the link when the
  // successor happened to be in the page and hide it otherwise.
  //
  // DETAIL ONLY, deliberately. The chain renders in the detail pane, and the
  // full task response is already over its wire budget (AWTD-1231), so this
  // must not ride the list route. `take: 1` because a completed occurrence has
  // at most one successor.
  nextOccurrences: { select: { id: true }, take: 1 },
  // A GitHub project's field values (AWTD-1208). Spread, not written inline:
  // without the `githubProjects` capability this contributes no relation at
  // all, so the query is byte-for-byte the one it was before fields existed.
  // The DETAIL shape always carries them — one task's handful of entries is a
  // few hundred bytes. The list route asks for them only on ?include=fields.
  ...taskFieldValuesSelect(),
  // The `assigned` rows behind `assignedBy` / `assignedAt` (ADEV-393), read with the task so the
  // event path pays no extra statement for them. Never on the wire as such.
  ...ASSIGNED_EVENTS_INCLUDE,
} as const

/**
 * The v1 task for `taskId`, or null if it no longer exists. No access check:
 * the GET route checks the caller first, and an event is only given this shape
 * for recipients who can see the task.
 */
export async function loadV1Task(taskId: string) {
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    include: V1_TASK_READ_INCLUDE,
  })
  if (!task) return null
  const assignments = await resolveTaskAssignments([task], task.events ?? [])
  const [named] = await nameTaskAgents([shapeV1Task(task, assignments.get(task.id))])
  return named
}

type V1TaskRow = Prisma.TaskGetPayload<{ include: typeof V1_TASK_READ_INCLUDE }>

/**
 * Shape a row read with V1_TASK_READ_INCLUDE for the wire. Exported, and pure,
 * so the wire-shape contract fixture runs this exact code (AWTD-1263).
 */
export function shapeV1Task(task: V1TaskRow, assignment: TaskAssignment = NO_ASSIGNMENT) {
  // Both of these are storage shapes that a flat field replaces below, and
  // neither may also go out raw — that would put two spellings of one fact on
  // the wire. `nextOccurrences` becomes `nextOccurrenceId`; `fieldValues` is
  // one row per value with five nullable columns and becomes the compact
  // `fields` map, which is the payload §9.4.3 exists to avoid carrying twice.
  const { nextOccurrences, fieldValues, events, ...rest } = task as V1TaskRow & { fieldValues?: unknown }
  void nextOccurrences
  void fieldValues
  void events
  return {
    // `remote` and `syncState` on a GitHub-backed task only (AWTD-1222); the
    // raw remote columns go out in the same step.
    ...withTaskRemote(withoutClaimOrigin(rest)),
    // Who is working it, from where and whether they are alive (ADEV-733); absent unless an agent
    // holds the task in Doing. Built from `rest` so the stored origin columns never go out raw.
    ...v1TaskWorkingPatch(rest),
    // Query is newest-first so the cap keeps recent comments; the wire order
    // stays ascending, which is what clients always received (task a86b5bed).
    // Copied, not reversed in place: the row may be shared with the caller.
    comments: task.comments ? [...task.comments].reverse() : task.comments,
    // iOS expects a flat listIds array alongside the relation
    listIds: task.lists?.map(list => list.id) || [],
    // Everyone assigned, `assigneeId` first (AWTD-1190).
    assigneeIds: assigneeIdsOf(task),
    // The successor, flattened from the relation (AWTD-1219). Null rather than
    // absent: a client reading the chain wants "no next occurrence" and "this
    // payload does not carry the chain" to look the same, because on web they
    // are — only the detail shape carries it at all.
    nextOccurrenceId: task.nextOccurrences?.[0]?.id ?? null,
    // Who gave the task its current assignee, and when (ADEV-393, lib/tasks/task-assigned-by.ts).
    // Always present on this shape; null when the trail does not say.
    assignedBy: assignment.assignedBy,
    assignedAt: assignment.assignedAt,
    ...({
      // Live blockers only (ADEV-45): a finished blocker on a board the caller
      // cannot read otherwise looks like an open block, and agents re-parked
      // tasks on it. The completed row stays in storage as history.
      blockedBy: task.blockedBy?.filter(row => !row.blockingTask?.completed).map(row => row.blockingTaskId) ?? [],
      blocks: task.blocks?.map(row => row.blockedTaskId) ?? [],
    } satisfies V1TaskBlockerIds),
    // `fields` when there is something to say, and no key at all otherwise, so
    // a task outside a GitHub board looks exactly as it did before (AWTD-1208).
    ...v1TaskFieldsPatch((task as { fieldValues?: Parameters<typeof v1TaskFieldsPatch>[0] }).fieldValues),
  }
}

export type V1Task = NonNullable<Awaited<ReturnType<typeof loadV1Task>>>

/**
 * The Prisma `select` for `GET /api/v1/tasks`. Here rather than inline in the
 * route so the wire-shape contract fixture reads its rows through this exact
 * select (AWTD-1263): a column added here shows up in the fixture, and
 * `check:contract-fixtures` fails until it is regenerated.
 */
export function v1TaskListSelect(opts: {
  omit: ReadonlySet<string>
  leanListMembers: boolean
  includeComments: boolean
  includeFields: boolean
  /** `?include=estimate`: each task's latest label and sort key (ADEV-281). */
  includeEstimate?: boolean
}) {
  const { omit, leanListMembers, includeComments, includeFields, includeEstimate = false } = opts
  return {
    id: true,
    title: true,
    // Absent from the select, not `false`: that is what leaves the key
    // out of the row and so out of the JSON. `description: null` already
    // means "this task has no description", and a client that cannot
    // tell "not sent" from "empty" overwrites good text with none.
    ...(omit.has('description') ? {} : { description: true }),
    assigneeId: true,
    assigneeIds: true,
    creatorId: true,
    dueDateTime: true,
    isAllDay: true,
    reminderTime: true,
    reminderSent: true,
    reminderType: true,
    repeating: true,
    repeatingData: true,
    repeatFrom: true,
    occurrenceCount: true,
    priority: true,
    isPrivate: true,
    completed: true,
    completedAt: true,
    completedSource: true,
    // Terminal state other than done (task 11042ae3). Without this a
    // client cannot tell "done" from "won't do" in a list view — the
    // whole point of the field.
    closedReason: true,
    // Human-readable identifier (task 12f54df4). Minted on create and
    // resolvable by GET, but omitting it here meant no client could ever
    // *display* one, which is where its value actually is.
    identifier: true,
    sequence: true,
    // Board status as a state (AWTD-562) — without this no client can
    // render a board from the field.
    statusRole: true,
    // The claim lease (AWTD-1688). The detail shape always carried it; this
    // list did not, so the claim heartbeat (scripts/heartbeat-held-claims.ts),
    // which reads the board here, saw no lease on any task and renewed none.
    // Leases lapsed mid-work and a second worker built the same task (ADEV-310).
    claimHolderId: true,
    claimWorkerId: true,
    claimLeaseExpiresAt: true,
    claimHeartbeatAt: true,
    // Where the claim came from, read for `working` (ADEV-733); the raw columns stay off the wire.
    claimDevice: true,
    claimSession: true,
    claimSessionUrl: true,
    claimCommentId: true,
    claimStartedAt: true,
    // Why the server put the task in front of a person (docs/specs/STUCK_TASK_ESCALATION.md).
    attentionReason: true,
    attentionAt: true,
    createdAt: true,
    updatedAt: true,
    originalTaskId: true,
    sourceListId: true,
    clientRequestId: true,
    parentTaskId: true,
    // Read for `remote` and `syncState`; withTaskRemote keeps the raw
    // columns off the wire (AWTD-1222).
    remoteNodeId: true,
    remoteKind: true,
    remoteVersion: true,
    syncState: true,
    lists: {
      select: {
        // Required for permission checks: getUserRoleInList resolves
        // OWNER from this. Without it an owner who is not also a
        // listMembers row resolves to NO role, and the task renders
        // read-only — which is what happened to every task carrying a
        // status, since lists[0] is the status list. (Task 5208e723.)
        ownerId: true,
        id: true,
        name: true,
        color: true,
        githubRepositoryId: true,
        ...(leanListMembers ? {} : {
          listMembers: {
            select: {
              id: true,
              listId: true,
              userId: true,
              role: true,
            }
          },
        }),
      },
    },
    assignee: {
      select: {
        id: true,
        name: true,
        email: true,
        image: true,
        isAIAgent: true,
      },
    },
    creator: {
      select: {
        id: true,
        name: true,
        email: true,
        image: true,
        isAIAgent: true,
      },
    },
    ...(includeComments && {
      comments: {
        select: {
          id: true,
          content: true,
          createdAt: true,
          author: {
            select: {
              id: true,
              name: true,
              email: true,
              image: true,
              isAIAgent: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' as const },
        // Bound the fetch — previously unbounded, so a task with hundreds
        // of comments bloated the collection payload × every task.
        take: 20,
      },
    }),
    // GitHub project field values, only when asked and only where the
    // capability is on (AWTD-1208). Spreading `{}` otherwise means the
    // relation is absent from the query Prisma builds, not merely unread.
    ...taskFieldValuesSelect(includeFields),
    // The latest estimate's label and sort key, only when asked (ADEV-281).
    ...taskEstimateSelect(includeEstimate),
  }
}

/**
 * A task as one row of `GET /api/v1/tasks` — the list page, which is also the
 * clients' full sync. Leaner than the detail shape: no attachments, blockers or
 * occurrence chain, and `description` / `lists[].listMembers` are absent from
 * the row (so from the JSON) when the caller omitted them.
 *
 * Here rather than inline in the route so the wire-shape contract fixture runs
 * this exact code (AWTD-1263).
 */
export function shapeV1ListPageTask<
  T extends Parameters<typeof withTaskRemote>[0] & WorkingRow & {
    lists?: { id: string }[] | null
    assigneeId?: string | null
    assigneeIds?: readonly string[] | null
  },
>(task: T) {
  // The storage shape never goes out: `fieldValues` is one row per value
  // with five nullable columns, and `fields` is the compact map that
  // replaces it (AWTD-1208).
  const { fieldValues, estimates, ...rest } = task as T & {
    fieldValues?: Parameters<typeof v1TaskFieldsPatch>[0]
    estimates?: TaskEstimateRow[]
  }
  return {
    // `remote` and `syncState` on a GitHub-backed task only (AWTD-1222);
    // the raw remote columns go out in the same step.
    ...withTaskRemote(withoutClaimOrigin(rest)),
    // Who is working it (ADEV-733), as on the single read.
    ...v1TaskWorkingPatch(rest),
    // iOS expects a flat listIds array alongside the relation
    listIds: task.lists?.map(list => list.id) || [],
    // Everyone assigned, `assigneeId` first (AWTD-1190).
    assigneeIds: assigneeIdsOf(task),
    ...v1TaskFieldsPatch(fieldValues),
    ...v1TaskEstimatePatch(estimates),
  }
}

/** The `meta` block of `GET /api/v1/tasks`. */
export function v1TaskPageMeta(args: {
  total: number
  limit: number
  offset: number
  authSource: string
  omit: ReadonlySet<string>
}) {
  return {
    total: args.total,
    limit: args.limit,
    offset: args.offset,
    apiVersion: 'v1' as const,
    authSource: args.authSource,
    // What the server actually dropped. A client caching these rows has
    // to know the records are partial, and an unrecognised `omit` name is
    // ignored rather than rejected — so this is how a caller sees whether
    // its request was understood. Absent on a full response.
    ...(args.omit.size > 0 ? { omitted: [...args.omit] } : {}),
  }
}

/**
 * The full v1 task for a task event, or undefined. Undefined means the event
 * goes out lean and the client fetches, exactly as before AWTD-1040 — a failed
 * read must never cost the event itself.
 */
export async function loadV1TaskForEvent(taskId: string): Promise<V1Task | undefined> {
  try {
    return (await loadV1Task(taskId)) ?? undefined
  } catch (err) {
    log.error({ err }, 'Failed to load the v1 task for a task event')
    return undefined
  }
}

/**
 * The same, for a batch of tasks in one query (AWTD-1124). A task missing from
 * the map goes out lean, and a failed read sends them all lean.
 */
export async function loadV1TasksForEvent(taskIds: string[]): Promise<Map<string, V1Task>> {
  if (taskIds.length === 0) return new Map()
  try {
    const rows = await prisma.task.findMany({
      where: { id: { in: taskIds } },
      include: V1_TASK_READ_INCLUDE,
    })
    const assignments = await resolveTaskAssignments(rows, rows.flatMap(row => row.events ?? []))
    const tasks = await nameTaskAgents(rows.map(row => shapeV1Task(row, assignments.get(row.id))))
    return new Map(tasks.map(task => [task.id, task]))
  } catch (err) {
    log.error({ err }, 'Failed to load the v1 tasks for task events')
    return new Map()
  }
}
