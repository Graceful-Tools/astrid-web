"use client"

/**
 * The add-a-task bar at the foot of a board column (ADEV-63): the same
 * add bar the list uses — checkbox with the priority/assignee picker, a
 * growing field, ⊕ to add and open — so a column is no longer a bare input
 * with a square "+". The card joins the column's status (a role, never a list
 * id, see resolveProjectColumnCreate) and the given list.
 */
import React from "react"
import { AddTaskInput } from "@/components/add-task-input"
import { resolveProjectColumnCreate, type ProjectBoardColumn } from "@/lib/project-status"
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
  /**
   * A lane starts on its own list and the pick is this composer's alone (ADEV-930): the shared
   * pick belongs to the flat board, where every column files into one list.
   */
  pickInColumn?: boolean
  testId?: string
}

export function BoardColumnQuickAdd({ listId, lists, column, currentUser, onCreateTask, listPicker, pickInColumn, testId }: BoardColumnQuickAddProps) {
  const [draft, setDraft] = React.useState("")
  const [laneListId, setLaneListId] = React.useState<string | null>(null)
  const pickedHere = pickInColumn && laneListId && listPicker?.choices.some(list => list.id === laneListId) ? laneListId : null
  const targetListId = pickedHere ?? listId
  const picker = pickInColumn && listPicker ? { choices: listPicker.choices, onPick: setLaneListId } : listPicker
  return (
    // No divider above the bar: iOS draws none (ADEV-838 B1).
    <div className="shrink-0 py-2 board-column-quick-add" data-testid={testId}>
      <AddTaskInput
        variant="inline"
        selectedListId={targetListId ?? ""}
        availableLists={lists}
        listPicker={picker}
        availableUsers={[]}
        currentUser={currentUser ?? undefined}
        quickTaskInput={draft}
        setQuickTaskInput={setDraft}
        onKeyDown={() => {}}
        isSessionReady
        placeholderKey="tasks.board.addTaskPlaceholder"
        onCreateTask={(title, options) =>
          onCreateTask(title, { ...options, ...resolveProjectColumnCreate(column, targetListId) })
        }
      />
    </div>
  )
}
