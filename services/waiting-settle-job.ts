/**
 * The scheduled Waiting settle job, and its one-off backfill (Jon, 2026-11-12).
 *
 * The Waiting lane must leave by itself on every board, not only when a fixall loop sweeps (R3),
 * and a Ready task with a future date belongs in Waiting (R5). Every non-completed task in Waiting,
 * or in Ready with a future date, is put to astrid-core's `waitingSettle` (lib/waiting-rules.ts)
 * and the answer applied. The job never decides a lane itself.
 *
 * Two switches, both defaulting to `dry-run` — plan and report, write nothing
 * (lib/waiting-enforcement.ts):
 *
 * - `WAITING_SETTLE_MODE`: wake (`wakeToReady`) and park (`parkInWaiting`, unassigned).
 * - `WAITING_BACKFILL_MODE`: the one-off clean-up of data written before the rule —
 *   Waiting tasks that HAVE a condition but are assigned are unassigned (R2); Waiting tasks with
 *   NO condition at all (`resolveToInbox`) go to Inbox, keeping their assignee (R3).
 *
 * A condition-less Waiting task is the backfill's, not the settle's, while
 * `WAITING_ENFORCE_NATIVE=lenient`: a native app may still put one there (it has no picker), and
 * bouncing it to Inbox every few minutes would undo the user's drag in a loop. With `enforce`, the
 * settle resolves them too, as R3 says.
 *
 * The report names tasks (identifier and title) only on boards the reader owns; for everyone
 * else's it gives counts. It never carries an assignee.
 */
import { createLogger } from '@/lib/logger'
import { getPrisma8 } from '@/lib/prisma8'
import { DOING_STATUS_ROLE, READY_STATUS_ROLE, WAITING_STATUS_ROLE } from '@/lib/task-status'
import { BLOCKER_CLEARED_COLUMNS, isBlockerCleared } from '@/lib/task-dependencies'
import { parseBlockedConditions } from '@/lib/ready-queue-scope'
import { hasWaitCondition, waitingSettle, type SettleAction, type Settlement } from '@/lib/waiting-rules'
import { backfillModeFrom, nativeEnforcementFrom, settleModeFrom, type JobMode, type NativeEnforcement } from '@/lib/waiting-enforcement'
import { applySettlement } from '@/services/task-dependency.service'

const log = createLogger('services.waiting-settle-job')

/** Rows read per page, so a large table is walked rather than loaded. */
const PAGE = 500

/**
 * - `unassign`: a Waiting task with a condition, still assigned (R2).
 * - `toInbox`: a Waiting task with no condition at all (R3).
 * - `toDoing`: finished agent work parked in Waiting on its own deploy — latest marker a current
 *   `AWAITING-DEPLOY: <sha>`. R6: it belongs in Doing, still assigned (land-and-deploy completes
 *   it from Doing / Testing only). Never unassigned, never Inbox.
 */
export type BackfillAction = 'unassign' | 'toInbox' | 'toDoing'

export interface PlannedMove {
  taskId: string
  action: SettleAction | BackfillAction
  from: string | null
  to: string | null
  clearAssignee: boolean
  /** Set when the task is on a board the reader owns. */
  identifier?: string | null
  title?: string
}

export interface WaitingJobReport {
  now: string
  settleMode: JobMode
  backfillMode: JobMode
  nativeEnforcement: NativeEnforcement
  scanned: number
  settle: { counts: Partial<Record<SettleAction, number>>; heldForBackfill: number; applied: number }
  backfill: { counts: Record<BackfillAction, number>; applied: number }
  /** Moves on boards the reader owns, by name. Empty when no reader was given. */
  detail: PlannedMove[]
}

interface Candidate {
  id: string
  title: string
  identifier: string | null
  statusRole: string | null
  dueDateTime: Date | null
  isAllDay: boolean
  assigneeId: string | null
  completed: boolean
  /** The holder a handoff remembered (AWTD-1686, R8): a wake gives the task back to them. */
  handoffReturnAssigneeId?: string | null
  blockedBy: Array<{ blockingTaskId: string; blockingTask: { completed: boolean; statusRole?: string | null } | null }>
  /** Its latest marker comment is a current AWAITING-DEPLOY (lib/ready-queue-scope.ts). */
  awaitingDeploy?: boolean
}

/**
 * The plan for one task: what the settle and the backfill would each do. Pure, so the decision
 * table is tested without a database.
 */
export function planTask(
  task: Omit<Candidate, 'title' | 'identifier'>,
  now: Date,
  nativeEnforcement: NativeEnforcement,
): { settle?: { settlement: Settlement; heldForBackfill: boolean }; backfill?: BackfillAction } {
  // `completed` here means cleared: done, or in Testing (ADEV-852).
  const blockers = task.blockedBy.map(row => ({ id: row.blockingTaskId, completed: isBlockerCleared(row.blockingTask) }))
  const plan: ReturnType<typeof planTask> = {}
  // Awaiting its own deploy (R6): Doing, assignee kept. The settle never touches it — waking it to
  // Ready or resolving it to Inbox would hand finished work back to the queue.
  if (task.awaitingDeploy && !task.completed && task.statusRole === WAITING_STATUS_ROLE) {
    plan.backfill = 'toDoing'
    return plan
  }
  const settlement = waitingSettle(task, blockers, now, task.handoffReturnAssigneeId)

  if (settlement.action !== 'stay') {
    plan.settle = {
      settlement,
      heldForBackfill: settlement.action === 'resolveToInbox' && nativeEnforcement === 'lenient',
    }
  }
  if (!task.completed && task.statusRole === WAITING_STATUS_ROLE) {
    if (settlement.action === 'resolveToInbox') {
      plan.backfill = 'toInbox'
    } else if (
      settlement.action === 'stay' &&
      task.assigneeId &&
      hasWaitCondition(task.dueDateTime ? task.dueDateTime.getTime() : null, blockers, now)
    ) {
      plan.backfill = 'unassign'
    }
  }
  return plan
}

/**
 * Which of these tasks sit on a board (a list, or its project) the reader owns — asked of the
 * database, so the ownership rule is the query's and not restated here.
 */
async function ownedByReader(taskIds: string[], readerId: string | null): Promise<Set<string>> {
  if (!readerId || taskIds.length === 0) return new Set()
  const db = await getPrisma8()
  const { or } = await import('@prisma/orm-postgres/orm-client')
  const owned = await db.orm.public.Task
    .where(task => task.id.in(taskIds))
    .where(task => task.lists.some(list => or(list.ownerId.eq(readerId), list.project.some({ ownerId: readerId }))))
    .select('id')
    .all()
  return new Set(owned.map(task => task.id))
}

/**
 * Which of these Waiting tasks are parked on their own deploy: the latest marker-bearing comment
 * carries `AWAITING-DEPLOY: <sha>` — lib/ready-queue-scope.ts `parseBlockedConditions`, the rule
 * the agent loops read, not a second spelling of it. Only marker-bearing comments are read.
 */
async function awaitingDeployIds(taskIds: string[]): Promise<Set<string>> {
  if (taskIds.length === 0) return new Set()
  const db = await getPrisma8()
  const { or } = await import('@prisma/orm-postgres/orm-client')
  const comments = await db.orm.public.Comment
    .where(comment => comment.taskId.in(taskIds))
    .where(comment => or(...['awaiting-deploy:', 'blocked-by:', 'blocked-on:'].map(marker => comment.content.ilike(`%${marker}%`))))
    .select('taskId', 'content', 'createdAt')
    .all()
  const byTask = new Map<string, Array<{ content: string | null; createdAt: string }>>()
  for (const comment of comments) {
    const list = byTask.get(comment.taskId) ?? []
    list.push({ content: comment.content, createdAt: comment.createdAt.toISOString() })
    byTask.set(comment.taskId, list)
  }
  return new Set([...byTask].filter(([, list]) => parseBlockedConditions(list).awaitingDeploy !== null).map(([id]) => id))
}

/**
 * Run the job once. `readerId` is whose boards the report may name tasks on (the admin asking).
 * Modes default to the env switches; a caller may pass a stricter one (the report always dry-runs).
 */
export async function runWaitingSettleJob(args: {
  now?: Date
  settleMode?: JobMode
  backfillMode?: JobMode
  nativeEnforcement?: NativeEnforcement
  readerId?: string | null
} = {}): Promise<WaitingJobReport> {
  const now = args.now ?? new Date()
  const settleMode = args.settleMode ?? settleModeFrom()
  const backfillMode = args.backfillMode ?? backfillModeFrom()
  const nativeEnforcement = args.nativeEnforcement ?? nativeEnforcementFrom()
  const readerId = args.readerId ?? null

  const report: WaitingJobReport = {
    now: now.toISOString(),
    settleMode,
    backfillMode,
    nativeEnforcement,
    scanned: 0,
    settle: { counts: {}, heldForBackfill: 0, applied: 0 },
    backfill: { counts: { unassign: 0, toInbox: 0, toDoing: 0 }, applied: 0 },
    detail: [],
  }
  if (settleMode === 'off' && backfillMode === 'off') return report

  const db = await getPrisma8()
  const { and, or } = await import('@prisma/orm-postgres/orm-client')
  const candidates = db.orm.public.Task
    // GitHub-backed tasks and boards change through their backend's write-through, which this
    // system job has no actor for: left alone until it does.
    .where({ completed: false, remoteNodeId: null })
    .where(task => task.lists.none(list => list.remoteNodeId.isNotNull()))
    .where(task => or(
      task.statusRole.eq(WAITING_STATUS_ROLE),
      and(task.statusRole.eq(READY_STATUS_ROLE), task.dueDateTime.gt(now)),
    ))
    .select('id', 'title', 'identifier', 'statusRole', 'dueDateTime', 'isAllDay', 'assigneeId', 'completed', 'handoffReturnAssigneeId')
    .include('blockedBy', links => links
      .select('blockingTaskId')
      .include('blockingTask', task => task.select(...BLOCKER_CLEARED_COLUMNS)))
    .orderBy(task => task.id.asc())
    .limit(PAGE)

  let cursor: string | undefined
  for (;;) {
    const after = cursor
    const page: Candidate[] = await (after ? candidates.where(task => task.id.gt(after)) : candidates).all()
    if (page.length === 0) break
    cursor = page[page.length - 1].id
    const owned = await ownedByReader(page.map(task => task.id), readerId)
    const deploying = await awaitingDeployIds(page.filter(task => task.statusRole === WAITING_STATUS_ROLE).map(task => task.id))
    for (const task of page) task.awaitingDeploy = deploying.has(task.id)

    for (const task of page) {
      report.scanned++
      const plan = planTask(task, now, nativeEnforcement)
      const named = owned.has(task.id) ? { identifier: task.identifier, title: task.title } : {}

      // The backfill first: it owns the condition-less tasks, and its unassign is a no-op for the settle.
      if (plan.backfill && backfillMode !== 'off') {
        report.backfill.counts[plan.backfill]++
        const move: PlannedMove = {
          taskId: task.id,
          action: plan.backfill,
          from: task.statusRole,
          to: plan.backfill === 'toInbox' ? null : plan.backfill === 'toDoing' ? DOING_STATUS_ROLE : WAITING_STATUS_ROLE,
          clearAssignee: plan.backfill === 'unassign',
        }
        if (named.title !== undefined) report.detail.push({ ...move, ...named })
        if (backfillMode === 'apply') {
          if (await applyPlanned(move, task, now, nativeEnforcement)) report.backfill.applied++
          continue
        }
      }

      if (plan.settle && settleMode !== 'off') {
        const { settlement, heldForBackfill } = plan.settle
        if (heldForBackfill) {
          report.settle.heldForBackfill++
          continue
        }
        report.settle.counts[settlement.action] = (report.settle.counts[settlement.action] ?? 0) + 1
        const move: PlannedMove = {
          taskId: task.id,
          action: settlement.action,
          from: task.statusRole,
          to: settlement.statusRole,
          clearAssignee: settlement.assignee === 'clear',
        }
        if (named.title !== undefined) report.detail.push({ ...move, ...named })
        // The returned holder is not in `move`: the report never carries an assignee.
        const returnTo = settlement.assignee === 'return' ? settlement.returnAssigneeId : undefined
        if (settleMode === 'apply' && (await applyPlanned(move, task, now, nativeEnforcement, returnTo))) report.settle.applied++
      }
    }
    if (page.length < PAGE) break
  }

  log.info(
    {
      settleMode,
      backfillMode,
      nativeEnforcement,
      scanned: report.scanned,
      settle: report.settle,
      backfill: report.backfill,
    },
    settleMode === 'apply' || backfillMode === 'apply' ? 'waiting settle: applied' : 'waiting settle: planned (dry run)',
  )
  return report
}

/**
 * Apply one planned move: conditional on the lane, date and assignee the plan saw, and re-decided
 * from the task's blockers as they are now, so a concurrent edit makes the plan stale rather than
 * wrong (it is planned again on the next run).
 */
async function applyPlanned(
  move: PlannedMove,
  planned: Candidate,
  now: Date,
  nativeEnforcement: NativeEnforcement,
  returnAssigneeId?: string,
): Promise<boolean> {
  try {
    return await applySettlement({
      taskId: move.taskId,
      from: move.from,
      to: move.to,
      clearAssignee: move.clearAssignee,
      formerAssigneeId: planned.assigneeId,
      returnAssigneeId,
      kind: move.action === 'wakeToReady' ? 'unblocked' : 'status_changed',
      dueDateTime: planned.dueDateTime,
      recheck: ({ task, blockers }) => {
        const fresh = planTask(
          {
            ...task,
            awaitingDeploy: planned.awaitingDeploy,
            blockedBy: blockers.map(blocker => ({ blockingTaskId: blocker.id, blockingTask: { completed: blocker.completed } })),
          },
          now,
          nativeEnforcement,
        )
        return fresh.backfill === move.action || fresh.settle?.settlement.action === move.action
      },
    })
  } catch (err) {
    log.error({ err, taskId: move.taskId, action: move.action }, 'waiting settle: a move failed')
    return false
  }
}
