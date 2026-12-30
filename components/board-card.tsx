"use client"

/**
 * One card on a board, for the list board and the project board alike (ADEV-156).
 * The two boards used to declare this markup twice and had drifted; what really
 * differs between them (touch drag on the list board, the row's list id on the
 * project board) arrives as props.
 */
import React from "react"
import { TaskRowContent } from "@/components/task-row-content"
import { BoardCompletedOnPill } from "@/components/board-completed-on-pill"
import { BoardAttentionLine } from "@/components/board-attention-line"
import { BoardWorkingLine } from "@/components/board-working-line"
import { taskAttention } from "@/lib/task-attention"
import { EstimateControl } from "@/components/projects/EstimateControl"
import { PendingResultsLine } from "@/components/projects/PendingResultsLine"
import { shouldShowTaskIdentifier } from "@/lib/task-identifier-links"
import { useIsBulkSelected } from "@/hooks/task-manager/bulk-selection-context"
import type { ClickModifiers } from "@/lib/selection"
import type { Task, TaskList } from "@/types/task"

interface BoardCardProps {
  task: Task
  lists: TaskList[]
  currentUserId?: string
  /** The list the card is shown under: the board's list, or the project row's. */
  currentListId: string
  isSelected: boolean
  isMobile?: boolean
  isDone: boolean
  /**
   * May this person move the card? False draws it read-only: it opens, never drags (ADEV-1333), and
   * its mark neither opens the options sheet nor completes it (ADEV-1497).
   */
  canMove?: boolean
  testId?: string
  /** A card opens task details as a list row does, anchored to itself (AITD-679). */
  onActivate: (taskId: string, card: HTMLElement, modifiers?: ClickModifiers) => void
  /** The cards in this column and on the whole board, for Shift and Cmd/Ctrl+click (ADEV-705). */
  selectionScope?: { columnIds: readonly string[]; visibleIds: readonly string[] }
  onToggleComplete: () => void
  onCopyPublic?: () => void | Promise<void>
  /** Opens the options sheet: what a tap on any card's mark does (ADEV-977). */
  onOpenOptions?: () => void
  onPointerDown?: (event: React.PointerEvent<HTMLElement>) => void
  onPointerMove?: (event: React.PointerEvent<HTMLElement>) => void
  onPointerEnd?: () => void
  /** True when a long-press drag just ended on this card, so its click is swallowed. */
  consumeSuppressedClick?: (taskId: string) => boolean
}

export function BoardCard({
  task,
  lists,
  currentUserId,
  currentListId,
  isSelected,
  isMobile,
  isDone,
  canMove = true,
  testId,
  onActivate,
  selectionScope,
  onToggleComplete,
  onCopyPublic,
  onOpenOptions,
  onPointerDown,
  onPointerMove,
  onPointerEnd,
  consumeSuppressedClick,
}: BoardCardProps) {
  // One of several selected wears the same selected style as the single selection (ADEV-705).
  const inBulkSelection = useIsBulkSelected(task.id)
  isSelected = isSelected || inBulkSelection
  const isIdea = !task.completed && !task.statusRole && !!task.lists?.some(list => list.projectId)
  return (
    <div
      data-testid={testId}
      /* data-task-id, as on a list row: the details' click-outside close leaves a
       *  tap on another card to open that card, and the callout finds its anchor
       *  by it (AITD-679). */
      data-task-id={task.id}
      className={`task-row task-card board-card transition-theme relative theme-surface theme-border ${canMove ? "cursor-grab" : "cursor-pointer"} ${
        task.completed
          ? "task-row-completed theme-bg-hover"
          : isSelected
            ? "task-row-selected theme-bg-selected"
            : "theme-surface-hover"
      }`}
      draggable={canMove}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move"
        event.dataTransfer.setData("text/plain", task.id)
      }}
      onPointerDown={canMove ? onPointerDown : undefined}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onClick={(event) => {
        if (consumeSuppressedClick?.(task.id)) return
        onActivate(task.id, event.currentTarget, {
          shiftKey: event.shiftKey,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          displayedIds: selectionScope?.columnIds,
          visibleIds: selectionScope?.visibleIds,
        })
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          onActivate(task.id, event.currentTarget)
        }
      }}
      role="button"
      tabIndex={0}
      aria-haspopup="dialog"
    >
      <TaskRowContent
        task={task}
        currentUserId={currentUserId}
        isSelected={isSelected}
        isMobile={isMobile}
        onToggleComplete={canMove ? onToggleComplete : () => {}}
        onCopyPublic={onCopyPublic ?? (() => {})}
        identifier={shouldShowTaskIdentifier(task, "row-board", lists) ? task.identifier : null}
        currentListId={currentListId}
        openList={lists.find(list => list.id === currentListId)}
        inlineStatus={
          isDone ? (
            <BoardCompletedOnPill task={task} />
          ) : taskAttention(task) ? (
            /* The server put this card in front of a person; it says why (docs/specs/STUCK_TASK_ESCALATION.md). */
            <BoardAttentionLine task={task} currentUserId={currentUserId} />
          ) : task.statusRole === "doing" && task.working ? (
            /* A worked Doing card says so, from core's row (ADEV-722). */
            <BoardWorkingLine task={task} />
          ) : null
        }
        belowTitle={
          isDone || taskAttention(task) || (task.statusRole === "doing" && task.working) ? null : isIdea ? (
            /* An idea is an open Inbox card (ADEV-280); draws nothing outside Project Mode. */
            <EstimateControl taskId={task.id} projectId={task.lists?.find(list => list.projectId)?.projectId} compact />
          ) : (
            /* A card in the Pending results column says what it waits for (ADEV-282); nothing elsewhere. */
            <PendingResultsLine taskId={task.id} statusRole={task.statusRole} />
          )
        }
        onOpenOptions={canMove ? onOpenOptions : undefined}
        onBoard
      />
    </div>
  )
}
