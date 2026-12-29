"use client"

import React from "react"
import { createPortal } from "react-dom"

import { Button } from "@/components/ui/button"
import { useTranslations } from "@/lib/i18n/client"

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
