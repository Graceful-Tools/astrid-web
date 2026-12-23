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
 * Every surface asks `leadingControlOpensOptions`, the rule iOS and core share:
 *
 * - A list row and task details complete your own checkbox in ONE tap. "U" and
 *   anyone else's face open the sheet, whose Mark as done is the second tap.
 * - Everything on a board opens it, your own face included (036ef139, ADEV-457).
 *
 * Jon, 2026-12-23 (ADEV-977). Nothing asks again on top of the sheet.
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
  const onBoard = surface === 'boardRow' || surface === 'boardCard'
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
