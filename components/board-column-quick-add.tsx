"use client"

/**
 * The add-a-task bar at the foot of a board column (ADEV-63): the same
 * add bar the list uses — checkbox with the priority/assignee picker, a
 * growing field, ⊕ to add and open — so a column is no longer a bare input
 * with a square "+". The card joins the column's status (a role, never a list
 * id, see resolveProjectColumnCreate) and the given list.
 */
import React from "react"
import { TaskComposer } from "@/components/TaskComposer"
import type { ProjectBoardColumn } from "@/lib/project-status"
import type { CreateTaskOptions } from "@/hooks/task-manager/create-task-options"
import type { TaskList, User } from "@/types/task"
import type { QuickAddListPicker } from "@/lib/quick-add"

interface BoardColumnQuickAddProps {
  listId: string | undefined
  lists: TaskList[]
  column: ProjectBoardColumn
  currentUser?: User | null
  onCreateTask: (title: string, options?: CreateTaskOptions) => Promise<string | null>
  listPicker?: QuickAddListPicker
  testId?: string
}

export function BoardColumnQuickAdd({ listId, lists, column, currentUser, onCreateTask, listPicker, testId }: BoardColumnQuickAddProps) {
  // Done adds a completed task to the list (ADEV-1006).
  const isDone = column.kind === "done"
  const create = React.useCallback(
    (title: string, options?: CreateTaskOptions) => onCreateTask(title, isDone ? { ...options, completed: true } : options),
    [onCreateTask, isDone],
  )
  return (
    // No divider above the bar: iOS draws none (ADEV-838 B1).
    <div className="shrink-0 py-2 board-column-quick-add" data-testid={testId}>
      <TaskComposer
        context={{ surface: "projectBoardColumn", listId, column }}
        variant="inline"
        lists={lists}
        listPicker={listPicker}
        currentUser={currentUser}
        onCreateTask={create}
      />
    </div>
  )
}
