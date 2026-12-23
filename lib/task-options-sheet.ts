/**
 * The task-options sheet: when the leading control opens it, and which column
 * it shows as current (ADEV-947).
 *
 * Four surfaces wired the sheet themselves, with three different gates
 * (`leadingControlOpensOptions` on a row, `isSomeoneElsesTask` on the two
 * boards and in task details) and three ways to find the current column. A
 * surface now says only WHERE it is; this file answers the rest.
 *
 * The answers are the ones each surface already gave. Changing one is a
 * product decision, made here, for every surface at once.
 */
import type { Task } from '@/types/task'
import { getTaskProjectColumnId, type ProjectBoardColumn } from '@/lib/project-status'
import { taskColumnId } from '@/lib/task-status'
import {
  isSomeoneElsesTask,
  leadingControlOpensOptions,
  taskLeadingControlKind,
} from '@/lib/task-leading-control'

/**
 * Where the task is drawn.
 *
 * - `listRow`: a row in a list with no board.
 * - `boardRow`: a row in a list that has a board (the board's "list" mode).
 * - `boardCard`: a card on a project board or a status board.
 * - `taskDetail`: the task details header.
 */
export type TaskOptionsSurface = 'listRow' | 'boardRow' | 'boardCard' | 'taskDetail'

type OptionsTask = Pick<Task, 'assigneeId' | 'completed'>

/**
 * Does the leading control open the options sheet here, rather than complete
 * the task?
 *
 * - A row asks `leadingControlOpensOptions`: any mark that is not a checkbox,
 *   any row of a board, and anyone else's task (036ef139, AWTD-877, AWTD-919).
 * - A board card opens it for SOMEONE ELSE'S task only. Your own completes on
 *   the tap, and an unassigned one asks first in the control itself (ADEV-56).
 * - Task details opens it for every open task (ADEV-977).
 */
export function taskOptionsSheetOpens({
  task,
  currentUserId,
  surface,
}: {
  task: OptionsTask
  currentUserId?: string | null
  surface: TaskOptionsSurface
}): boolean {
  const isSomeoneElses = isSomeoneElsesTask({ assigneeId: task.assigneeId, currentUserId })
  // Task details opens it for every OPEN task, yours and nobody's included, so
  // one sheet answers every tap on the checkbox there (ADEV-977). Reopening a
  // completed task of yours or nobody's stays one tap.
  if (surface === 'taskDetail') return isSomeoneElses || !task.completed
  if (surface === 'boardCard') return isSomeoneElses

  const onBoard = surface === 'boardRow'
  return leadingControlOpensOptions({
    onBoard,
    isSomeoneElses,
    kind: taskLeadingControlKind({
      assigneeId: task.assigneeId,
      currentUserId,
      completed: Boolean(task.completed),
      surface: onBoard ? 'boardCard' : 'listRow',
    }),
  })
}

/**
 * The column the sheet marks as current. A board's own columns carry its
 * custom states, so with a board the answer comes from them; without one it is
 * the task's plain status column.
 */
export function taskOptionsColumnId(task: Task, boardColumns?: ProjectBoardColumn[] | null): string {
  return boardColumns ? getTaskProjectColumnId(task, boardColumns) : taskColumnId(task)
}
