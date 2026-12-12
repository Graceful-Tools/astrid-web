/**
 * "Waiting on tasks" — the decisions behind task-to-task blocking (AWTD-1002).
 *
 * Spec of record: docs/specs/TASK_BLOCKING_DEPENDENCIES.md.
 *
 * THE ONE THING THIS MODULE IS NOT ABOUT: when a Waiting task wakes. That is
 * astrid-core's Waiting rules (lib/waiting-rules.ts `waitingSettle` /
 * `waitingWrite`, Jon 2026-11-12) — "every blocker complete AND the date has
 * arrived" stated once, for the board, the server's scheduled job and the
 * agent loops alike. This module adds only what the product feature needs on
 * top of it: cycle refusal, and which lanes a blocker change may move.
 *
 * Everything here is pure. The database work is services/task-dependency.service.ts,
 * which is what lets the rules be stated once and tested without a Postgres.
 *
 * TWO VOCABULARIES, ON PURPOSE (Jon, 2026-09-25: *"we should not make it
 * 'blocked on' but 'waiting on' to make it more obvious that these are
 * connected (as well as due date)"*).
 *
 *   - **The product says "waiting on".** Every string a user reads is under
 *     `tasks.waitingOn.*`, and it names the same wait the due date does: the
 *     two are halves of one question, when can this start? (The row itself
 *     stays below Lists — the Who/Date/Priority/Lists order is a
 *     cross-platform contract nothing is interleaved into.)
 *   - **The data says "blocker".** `TaskDependency`, `blockedTaskId` /
 *     `blockingTaskId`, the v1 route paths, and the `BLOCKED-BY:` comment
 *     marker that parked agent tasks already depend on. Renaming those for a
 *     vocabulary change would break a convention in use for the sake of a word
 *     nobody sees.
 *
 * So a name here is a data name, and the translation to the user's word happens
 * exactly once, in the copy layer. Do not "fix" one side to match the other.
 */

import { READY_STATUS_ROLE } from '@/lib/task-status'
import { TESTING_STATUS_ROLE } from '@/lib/board-presets'

/**
 * Has this blocker stopped holding its dependents up (ADEV-852)?
 *
 * Done, or in Testing. Since ADEV-783 landed work sits in Testing until a person moves it to Done,
 * and the work a dependent needed is on `main` by then. Waiting for Done kept follow-ups waiting a
 * build cycle, and kept ADEV-846 in Waiting behind a blocker that had already landed.
 *
 * Every place that hands the Waiting rules a blocker's `completed` reads it through this, so the
 * rules see one answer. Unknown blockers (null) still block, as a hidden blocker does.
 */
export function isBlockerCleared(
  blocker: { completed?: boolean | null; statusRole?: string | null } | null | undefined,
): boolean {
  if (!blocker) return false
  if (blocker.completed) return true
  return (blocker.statusRole ?? '').trim().toLowerCase() === TESTING_STATUS_ROLE
}

/** The blocker fields `isBlockerCleared` reads, as a Prisma select. */
export const BLOCKER_CLEARED_SELECT = { completed: true, statusRole: true } as const

export interface DependencyCycleInput {
  /** The task that would be held up. */
  blockedTaskId: string
  /** The task it would wait for. */
  blockingTaskId: string
  /** The blockers of a task — the edges this walk follows. */
  blockersOf: (taskId: string) => Promise<string[]>
}

/**
 * Would adding this edge create a cycle?
 *
 * A cycle is a set of tasks none of which can EVER be promoted, so it is
 * refused at write time (409 `dependency_cycle`) rather than tolerated and
 * discovered later by a promoter that quietly does nothing. A silent deadlock
 * reads as a bug in the board.
 *
 * The walk goes up from the proposed blocker along `blockingTaskId` edges and
 * refuses if the blocked task is reachable. Self-blocking is the depth-0 case
 * of the same check, not a special case. Bounded by the visited set rather than
 * by a depth constant — *no hard coded numbers* — which also makes it terminate
 * on a graph that somehow already contains a cycle.
 */
export async function wouldCreateDependencyCycle(
  input: DependencyCycleInput,
): Promise<boolean> {
  const { blockedTaskId, blockingTaskId, blockersOf } = input
  if (blockedTaskId === blockingTaskId) return true
  return (await reachableTaskIds(blockingTaskId, blockersOf)).has(blockedTaskId)
}

/**
 * Every task reachable from `startId` along `edgesOf`, not counting the start
 * itself unless a cycle leads back to it.
 *
 * The one walk behind both the write check above (follow blockers up) and the
 * picker's exclusions (follow dependents down) — the spec asks for "the same
 * walk as the write check, so the user is never offered a choice that will be
 * refused", and two walks would be two answers. Bounded by the visited set
 * rather than a depth constant, so it terminates on a graph that somehow
 * already contains a cycle.
 */
export async function reachableTaskIds(
  startId: string,
  edgesOf: (taskId: string) => Promise<string[]>,
): Promise<Set<string>> {
  const reached = new Set<string>()
  const expanded = new Set<string>()
  const frontier = [startId]

  while (frontier.length > 0) {
    const current = frontier.pop() as string
    if (expanded.has(current)) continue
    expanded.add(current)

    for (const next of await edgesOf(current)) {
      reached.add(next)
      if (!expanded.has(next)) frontier.push(next)
    }
  }

  return reached
}

/** A search hit as the picker sees it — `lists` as `/api/v1/search` returns it. */
export interface BlockerCandidate {
  id: string
  lists?: Array<{ id: string }> | null
}

/**
 * What the picker offers, in the order it offers it.
 *
 * Drops the task itself and `excludedIds` (already linked, or would cycle), and
 * nothing else. Then puts tasks sharing a list with this one first, keeping
 * search order inside each group: most blockers are neighbours, and ranking is
 * not filtering, so a cross-board blocker is still one search away.
 */
export function rankBlockerCandidates<T extends BlockerCandidate>(input: {
  hits: T[]
  taskId: string
  taskListIds: string[]
  excludedIds: string[]
}): T[] {
  const excluded = new Set([input.taskId, ...input.excludedIds])
  const board = new Set(input.taskListIds)
  const offered = input.hits.filter(hit => !excluded.has(hit.id))
  const isNeighbour = (hit: T) => (hit.lists ?? []).some(list => board.has(list.id))
  return [...offered.filter(isNeighbour), ...offered.filter(hit => !isNeighbour(hit))]
}

function isReady(statusRole: string | null | undefined): boolean {
  return (statusRole ?? '').trim().toLowerCase() === READY_STATUS_ROLE
}

/**
 * Reopening a blocker re-blocks its dependents — but only out of `Ready`.
 *
 * A dependent in Ready was only there because the blocker was done, and that is
 * no longer true. A dependent in `Doing`, or in a project's custom state, is
 * left alone with a trail instead: yanking a card out from under someone
 * mid-work is worse than a stale lane, and they are the only one who can judge
 * whether the reopened blocker actually stops them. This mirrors
 * `resolveCompletionStatusTransition`'s instinct in lib/task-status.ts.
 */
export function shouldReblockOnBlockerReopened(statusRole: string | null | undefined): boolean {
  return isReady(statusRole)
}

/**
 * Adding a blocker to a `Ready` task moves it to `Waiting`.
 *
 * Ready means "actionable now" (Jon, 2026-08-29) and a blocked task is not, so
 * leaving it in Ready would be the column lying to whoever looks at the board —
 * the same failure the dated-task sweep exists to prevent.
 *
 * The mirror image of the reopen case above, deliberately: adding a blocker is
 * a deliberate statement about THIS task, while reopening a blocker is a
 * statement about a different one. A `Doing` task is not moved either way.
 */
export function shouldDemoteOnBlockerAdded(statusRole: string | null | undefined): boolean {
  return isReady(statusRole)
}

/** A blocker as the API renders it. See `hidden` for the permission case. */
export interface BlockerView {
  id: string
  title?: string
  identifier?: string | null
  completed?: boolean
  /**
   * The reader may not see this task. The COUNT is not a leak — they already
   * know something is holding their task — but the title would be, so a hidden
   * blocker carries an id and nothing else.
   */
  hidden?: true
}

/**
 * Render one blocker for a reader, hiding what they may not see.
 *
 * A blocker you cannot see STILL BLOCKS. Treating invisible blockers as
 * satisfied would promote work that is genuinely not ready, and do it *because*
 * of a permission boundary, which is the worst possible reason.
 */
export function toBlockerView(
  task: { id: string; title?: string | null; identifier?: string | null; completed?: boolean | null },
  visible: boolean,
): BlockerView {
  if (!visible) return { id: task.id, hidden: true }
  return {
    id: task.id,
    title: task.title ?? '',
    identifier: task.identifier ?? null,
    completed: Boolean(task.completed),
  }
}
