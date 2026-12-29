import React from "react"
import { useCompletionConfirmation } from "@/components/completion-confirmation"
import { TaskOptionsSheet } from "@/components/task-options-sheet"
import { useCarriedColumnMove } from "@/hooks/task-manager/useCarriedColumnMove"
import { applyProjectColumnTo, type ProjectBoardColumn } from "@/lib/project-status"
import type { Task, TaskList, User } from "@/types/task"

/**
 * Moving a board's card and opening its options sheet, for any board layout (ADEV-1477). A state
 * picked in the sheet and a card dropped on a column make the same move, so they cannot disagree.
 * Render `overlays` once, anywhere in the board.
 */
export function useBoardCardActions({ cards, allTasks, lists, columns, currentUser, canMove, onUpdateTask }: {
  /** The cards on the board: the only ones that move from it. */
  cards: Task[]
  /** Where the rest of a carried selection is looked up. */
  allTasks: Task[]
  lists: TaskList[]
  columns: ProjectBoardColumn[]
  currentUser?: User | null
  canMove: (task: Task) => boolean
  onUpdateTask: (task: Task) => void
}) {
  const [optionsTaskId, openOptions] = React.useState<string | null>(null)
  const completion = useCompletionConfirmation(currentUser?.id)
  const carriedMove = useCarriedColumnMove({ tasks: allTasks, lists, currentUser })

  const moveCard = (taskId: string, column: ProjectBoardColumn, { fromSheet = false } = {}) => {
    const task = cards.find(candidate => candidate.id === taskId)
    if (!task || !canMove(task)) return
    const apply = (moved: Task) => applyProjectColumnTo(moved, column.id, columns, lists, onUpdateTask)
    // The sheet is the confirmation and acts on the one task it shows, never on the
    // rest of a selection (ADEV-977).
    if (fromSheet) {
      apply(task)
      return
    }
    // Dragging one of several selected cards carries the rest (ADEV-705).
    if (carriedMove(taskId, column, apply)) return
    // A drop onto Done asks when the task is someone else's (ADEV-71). Nothing moves until the
    // answer: a cancelled drop leaves the card in its column.
    completion.requestColumnMove(task, column, () => apply(task))
  }

  const optionsTask = optionsTaskId ? cards.find(candidate => candidate.id === optionsTaskId) : undefined
  const overlays = (
    <>
      {optionsTask && (
        <TaskOptionsSheet
          task={optionsTask}
          isOpen
          onClose={() => openOptions(null)}
          currentUser={currentUser ?? undefined}
          // The board's own columns carry the project's custom states (AWTD-877).
          boardColumns={columns}
          onUpdateTask={onUpdateTask}
          onMoveToColumn={columnId => {
            const column = columns.find(candidate => candidate.id === columnId)
            if (column) moveCard(optionsTask.id, column, { fromSheet: true })
          }}
          onToggleComplete={() => onUpdateTask({ ...optionsTask, completed: !optionsTask.completed })}
        />
      )}
      {completion.dialog}
    </>
  )

  return { moveCard, openOptions, overlays }
}
