"use client"

/**
 * The one renderer of a board's columns and their cards (ADEV-1477): Done period, selection,
 * options, drops and quick add are wired here and nowhere else. A board says what it shows
 * (`presentBoardColumns`), whose it is, and what its cards may do.
 *
 * The list's own board draws with it. The project board's grouped and flat layouts still assemble
 * `BoardColumn` themselves and move here next, one at a time.
 */
import React from "react"
import { BoardCard } from "@/components/board-card"
import { BoardColumn } from "@/components/board-column"
import type { CreateTaskOptions } from "@/hooks/task-manager/create-task-options"
import type { DoneSince } from "@/lib/board-done-since"
import type { PresentedColumn } from "@/lib/board-presentation"
import type { ProjectBoardColumn } from "@/lib/project-status"
import type { QuickAddListPicker } from "@/lib/quick-add"
import type { ClickModifiers } from "@/lib/selection"
import { taskOptionsSheetOpens } from "@/lib/task-options-sheet"
import type { Task, TaskList, User } from "@/types/task"

/** A phone's long-press drag, for a board that has one: its cards fire no native drag events. */
export interface BoardTouchDrag {
  targetIndex: number | null
  onPointerDown: (event: React.PointerEvent<HTMLElement>, taskId: string, columnIndex: number) => void
  onPointerMove: (event: React.PointerEvent<HTMLElement>) => void
  onPointerEnd: () => void
  /** True when a drag just ended on this card, so its click is swallowed. */
  consumeSuppressedClick: (taskId: string) => boolean
}

interface BoardColumnsProps {
  columns: PresentedColumn[]
  /** The list these columns belong to, for the empty state's art. */
  list?: TaskList
  /** The list whose chip its cards do not repeat. */
  currentListId: string
  lists: TaskList[]
  currentUser?: User | null
  selectedTaskId: string | null
  /** Every card on the board: what Cmd/Ctrl+click reaches (ADEV-705). Built once per board (ADEV-1470). */
  visibleIds: readonly string[]
  isOneColumn: boolean
  doneSince: DoneSince
  onDoneSinceChange: (next: DoneSince) => void
  columnTestId: (column: ProjectBoardColumn) => string
  cardTestId?: (task: Task) => string
  quickAddTestId: (column: ProjectBoardColumn) => string
  /** The list a card typed here joins, and the sheet's List row when there is a choice. */
  quickAddListId: string | undefined
  listPicker?: QuickAddListPicker
  /** May this person move the card? False draws it read-only (ADEV-1333). */
  canMove: (task: Task) => boolean
  onDropCard: (taskId: string, column: ProjectBoardColumn) => void
  onOpenOptions: (taskId: string) => void
  onOpenTask?: (taskId: string, anchor?: HTMLElement, modifiers?: ClickModifiers) => void
  onUpdateTask: (task: Task) => void
  onCopyTask?: (taskId: string) => Promise<void>
  onCreateTask: (title: string, options?: CreateTaskOptions) => Promise<string | null>
  touchDrag?: BoardTouchDrag
}

export function BoardColumns({
  columns,
  list,
  currentListId,
  lists,
  currentUser,
  selectedTaskId,
  visibleIds,
  isOneColumn,
  doneSince,
  onDoneSinceChange,
  columnTestId,
  cardTestId,
  quickAddTestId,
  quickAddListId,
  listPicker,
  canMove,
  onDropCard,
  onOpenOptions,
  onOpenTask,
  onUpdateTask,
  onCopyTask,
  onCreateTask,
  touchDrag,
}: BoardColumnsProps) {
  return (
    <>
      {columns.map(({ column, tasks, columnIds }, columnIndex) => (
        <BoardColumn
          key={column.id}
          column={column}
          columnIndex={columnIndex}
          testId={columnTestId(column)}
          isOneColumn={isOneColumn}
          tasks={tasks}
          list={list}
          doneSince={doneSince}
          onDoneSinceChange={onDoneSinceChange}
          onDrop={(event) => {
            event.preventDefault()
            onDropCard(event.dataTransfer.getData("text/plain"), column)
          }}
          isTouchDragTarget={touchDrag?.targetIndex === columnIndex}
          quickAdd={{
            listId: quickAddListId,
            listPicker,
            lists,
            currentUser,
            onCreateTask,
            testId: quickAddTestId(column),
          }}
          renderCard={(task) => (
            <BoardCard
              task={task}
              lists={lists}
              testId={cardTestId?.(task)}
              currentUserId={currentUser?.id}
              currentListId={currentListId}
              isSelected={selectedTaskId === task.id}
              isMobile={isOneColumn}
              isDone={column.kind === "done"}
              canMove={canMove(task)}
              // A card opens details as a list row does and never expands in place (core DS30, AITD-679).
              onActivate={(taskId, card, modifiers) => onOpenTask?.(taskId, card, modifiers)}
              selectionScope={{ columnIds, visibleIds }}
              onToggleComplete={() => onUpdateTask({ ...task, completed: !task.completed })}
              onCopyPublic={() => onCopyTask?.(task.id)}
              onPointerDown={touchDrag && ((event) => touchDrag.onPointerDown(event, task.id, columnIndex))}
              onPointerMove={touchDrag?.onPointerMove}
              onPointerEnd={touchDrag?.onPointerEnd}
              consumeSuppressedClick={touchDrag?.consumeSuppressedClick}
              onOpenOptions={
                taskOptionsSheetOpens({ task, currentUserId: currentUser?.id, surface: "boardCard" })
                  ? () => onOpenOptions(task.id)
                  : undefined
              }
            />
          )}
        />
      ))}
    </>
  )
}
