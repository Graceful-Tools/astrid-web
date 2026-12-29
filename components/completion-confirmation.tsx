"use client"

import React from "react"

import { LazyCompletionConfirmation } from "@/components/TaskManager/lazy-panels"
import { completionNeedsConfirmation } from "@/lib/task-leading-control"
import { isDoneColumn } from "@/lib/task-status"

/** The assignee fields the dialog can name someone from. */
type AssigneeName = { name?: string | null; email?: string | null } | null | undefined

/** The person to name in the dialog or the sheet's row, or null when nobody holds the task. */
export function completionAssigneeLabel(assigneeId: string | null | undefined, assignee: AssigneeName): string | null {
  if (!assigneeId) return null
  // Assigned to someone whose name has not loaded is still assigned: say so
  // with an empty name rather than claim nobody holds it.
  return assignee?.name || assignee?.email || ''
}

/**
 * Ask before completing someone else's task (ADEV-56), where no sheet opens.
 *
 * `request(task, complete)` runs `complete` at once when the task is yours or
 * nobody's (ADEV-977) or the action is a reopen, and otherwise holds it until
 * the dialog is accepted.
 * Render `dialog` anywhere in the caller's tree — it portals itself.
 *
 * One hook rather than a dialog per surface because every completion surface
 * without the sheet must give the same answer. Do not wrap the options sheet's
 * own callbacks in it: that asks twice (ADEV-977).
 *
 * `requestColumnMove(task, column, move)` is the same question for a board
 * move (ADEV-71): a card dragged onto Done. Only a move INTO Done asks; every other column runs at once. The move is held, not
 * applied and undone, so a cancelled drag leaves the card where it was.
 *
 * Decide by `assigneeId`. `assignee` is only the name the dialog shows: a task
 * whose `assignee` has not loaded is still the task of whoever `assigneeId` says.
 */
export function useCompletionConfirmation(currentUserId: string | null | undefined) {
  const [pending, setPending] = React.useState<{ label: string; run: () => void } | null>(null)

  // Fetched once the page is up, so the question opens at once and still opens offline.
  React.useEffect(() => {
    import("@/components/completion-confirmation-dialog").catch(() => { /* asked for again when it opens */ })
  }, [])

  const request = React.useCallback(
    (
      task: { assigneeId?: string | null; assignee?: AssigneeName; completed?: boolean },
      complete: () => void,
    ) => {
      const holder = completionAssigneeLabel(task.assigneeId, task.assignee)
      if (
        holder !== null &&
        completionNeedsConfirmation({
          assigneeId: task.assigneeId,
          currentUserId,
          completed: task.completed,
        })
      ) {
        setPending({ label: holder, run: complete })
      } else {
        complete()
      }
    },
    [currentUserId],
  )

  const requestColumnMove = React.useCallback(
    (task: Parameters<typeof request>[0], column: { kind: string } | null | undefined, move: () => void) => {
      if (isDoneColumn(column)) request(task, move)
      else move()
    },
    [request],
  )

  const cancel = React.useCallback(() => setPending(null), [])

  const dialog = pending ? (
    <LazyCompletionConfirmation
      assigneeLabel={pending.label}
      onCancel={cancel}
      onConfirm={() => {
        setPending(null)
        pending.run()
      }}
    />
  ) : null

  return { request, requestColumnMove, dialog }
}
