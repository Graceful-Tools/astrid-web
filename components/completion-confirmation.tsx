"use client"

import React from "react"
import { createPortal } from "react-dom"

import { Button } from "@/components/ui/button"
import { useTranslations } from "@/lib/i18n/client"
import { completionNeedsConfirmation } from "@/lib/task-leading-control"
import { isDoneColumn } from "@/lib/task-status"

/**
 * "Complete this task?" — asked before finishing SOMEONE ELSE'S task where there
 * is no options sheet to say whose it is: a card dragged onto Done, a subtask's
 * checkbox, a reminder, the keyboard shortcut.
 *
 * Never on top of the options sheet, whose "Mark as done" row is already the
 * confirmation, and never for a task nobody holds (Jon, ADEV-977, reversing that
 * half of ADEV-56).
 *
 * Portalled to the body for the same reason the options sheet is
 * (components/priority-assignee-picker.tsx): it is rendered from inside panels
 * that scroll and clip, and a confirmation that can be cut off by its own
 * container is worse than none.
 *
 * It names the assignee. A dialog asking whether to complete "this task" over
 * an unlabelled photo is exactly the blind confirmation that trains people to
 * accept without reading.
 */
export function CompletionConfirmation({
  assigneeLabel,
  onCancel,
  onConfirm,
}: {
  /** Who holds the task. */
  assigneeLabel: string
  onCancel: () => void
  onConfirm: () => void
}) {
  const { t } = useTranslations()

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onCancel])

  if (typeof document === 'undefined') return null

  return createPortal(
    <div
      className="fixed inset-0 z-60 flex items-center justify-center p-4"
      onClick={event => event.stopPropagation()}
    >
      <div
        className="absolute inset-0 bg-black/40"
        aria-hidden="true"
        onClick={onCancel}
      />
      <div
        role="dialog"
        aria-modal="true"
        className="relative w-full max-w-xs rounded-2xl bg-theme-surface p-4 shadow-xl"
      >
        <p className="text-sm font-medium text-theme-primary">
          {t('tasks.confirmCompleteTitle')}
        </p>
        <p className="mt-1 text-xs text-theme-muted">
          {t('tasks.confirmCompleteAssigned', { name: assigneeLabel })}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button size="sm" onClick={onConfirm}>
            {t('common.complete')}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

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
    <CompletionConfirmation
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
