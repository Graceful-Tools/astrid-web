"use client"

/**
 * The "Mark as done" row of the quick changer (ADEV-158), the web twin of iOS's
 * `MarkDoneQuickSetRow` (ADEV-146/148/152).
 *
 * One row on the `bg-secondary` surface with the task row's own checkbox
 * (unchecked beside "Mark as done", checked beside "Mark as to-do", in the
 * task's priority colour).
 *
 * Someone else's task, or nobody's: the same row, with one muted line under the
 * label saying whose it is. The sheet is still the confirmation (AWTD-877,
 * ADEV-71), so tapping the row completes it. ADEV-823 replaced the separate
 * Cancel / Complete block that used to stand in for the row here, as iOS did in
 * ADEV-70/79.
 */
import { CheckboxArt } from "@/components/task-checkbox-art"
import { useTranslations } from "@/lib/i18n/client"

interface MarkDoneQuickSetRowProps {
  priority: number
  completed: boolean
  repeating?: boolean
  /** Whose task it is, when it is not yours; already translated. Omit for your own. */
  note?: string
  onToggleComplete: () => void
}

export function MarkDoneQuickSetRow({
  priority,
  completed,
  repeating,
  note,
  onToggleComplete,
}: MarkDoneQuickSetRowProps) {
  const { t } = useTranslations()

  return (
    <button
      type="button"
      data-testid="task-options-complete"
      onClick={onToggleComplete}
      className="w-full min-h-11 py-2 rounded-lg bg-secondary px-3 flex items-center gap-3 text-left text-sm font-medium text-theme-primary transition-all duration-fast active:scale-95"
    >
      <span data-testid="task-options-complete-icon" className="w-leading-control h-leading-control shrink-0 inline-flex">
        <CheckboxArt
          priority={priority}
          checked={completed}
          repeating={repeating}
          className="w-leading-control h-leading-control"
        />
      </span>
      <span className="flex flex-col min-w-0">
        <span>{completed ? t("tasks.markAsTodo") : t("tasks.markAsDone")}</span>
        {note && (
          <span className="text-xs font-normal text-theme-muted" data-testid="task-options-complete-holder">
            {note}
          </span>
        )}
      </span>
    </button>
  )
}
