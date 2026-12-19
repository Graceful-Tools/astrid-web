"use client"

/**
 * The task-options sheet for a task that exists (ADEV-947): priority, board
 * state, complete or reopen, and who holds it.
 *
 * ONE wiring of `PriorityAssigneePicker` for a list row, a board card and task
 * details. Each of those used to pass about twenty props it had derived from
 * the task itself, and they had drifted (three gates, three column lookups).
 * A surface now passes the task, where to send a change, and its board's
 * columns when it has a board. Whether the sheet opens at all is
 * `taskOptionsSheetOpens` (lib/task-options-sheet.ts).
 *
 * Every choice closes the sheet, as all four call sites did.
 */
import * as React from "react"
import type { Task, User } from "@/types/task"
import { PriorityAssigneePicker } from "@/components/priority-assignee-picker"
import type { ProjectBoardColumn } from "@/lib/project-status"
import { boardColumnsFor } from "@/lib/task-status"
import { taskOptionsColumnId } from "@/lib/task-options-sheet"

export interface TaskOptionsSheetProps {
  task: Task
  isOpen: boolean
  onClose: () => void
  /** The viewer. A row holds only an id; pass whichever the surface has. */
  currentUser?: User
  currentUserId?: string | null
  /**
   * The board's own columns, when the task is shown on a board. They carry the
   * project's custom states. Absent means the plain status columns.
   */
  boardColumns?: ProjectBoardColumn[]
  /** Saves a changed priority or assignee. Receives the whole task. */
  onUpdateTask: (task: Task) => void
  /** Moves the task to a column, by the surface's own move function. */
  onMoveToColumn: (columnId: string) => void
  /** Completes or reopens, by the surface's own function. */
  onToggleComplete: () => void
}

export function TaskOptionsSheet({
  task,
  isOpen,
  onClose,
  currentUser,
  currentUserId,
  boardColumns,
  onUpdateTask,
  onMoveToColumn,
  onToggleComplete,
}: TaskOptionsSheetProps) {
  const plainColumns = React.useMemo(() => boardColumnsFor(null), [])
  const listIds = React.useMemo(() => (task.lists || []).map(list => list.id), [task.lists])
  const unassign = React.useMemo(() => ({ task, apply: onUpdateTask }), [task, onUpdateTask])

  return (
    <PriorityAssigneePicker
      isOpen={isOpen}
      onClose={onClose}
      onSelect={(priority, assignee) => {
        onUpdateTask({
          ...task,
          priority: priority as Task["priority"],
          assigneeId: assignee?.id ?? null,
          assignee: assignee ?? null,
        })
        onClose()
      }}
      selectedPriority={task.priority}
      selectedAssignee={task.assignee ?? null}
      assigneeId={task.assigneeId ?? null}
      unassign={unassign}
      availableUsers={[]}
      taskId={task.id}
      listIds={listIds}
      currentUser={currentUser}
      currentUserId={currentUserId}
      statusColumns={boardColumns ?? plainColumns}
      selectedColumnId={taskOptionsColumnId(task, boardColumns)}
      onStatusSelect={columnId => {
        onMoveToColumn(columnId)
        onClose()
      }}
      completed={Boolean(task.completed)}
      repeating={task.repeating !== "never"}
      onToggleComplete={() => {
        onToggleComplete()
        onClose()
      }}
    />
  )
}

export default TaskOptionsSheet
