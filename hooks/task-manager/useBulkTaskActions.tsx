import React, { useCallback, useMemo, useState } from "react"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { useToast } from "@/hooks/use-toast"
import { postponeTaskDueDate, shiftTaskDueDate } from "@/lib/date-comparison"
import { useTranslations } from "@/lib/i18n/client"
import { countedCopy, planSelection, skippedNoticeLine, type SelectionAction, type SelectionPlan } from "@/lib/selection"
import type { Task } from "@/types/task"

export interface UseBulkTaskActionsProps {
  /** The selected tasks, in selection order (`useBulkSelection`). */
  selectedIds: readonly string[]
  tasks: readonly Task[]
  /** Whether the person may edit this task (the same answer the detail pane uses). */
  canEdit: (task: Task) => boolean
  updateTask: (task: Task) => void | Promise<void>
  deleteTask: (taskId: string) => void | Promise<void>
}

/**
 * The actions that already work on one task, applied to the whole selection (ADEV-705). Core's
 * `selectionPlan` says which tasks an action reaches and which it skips (a task the person cannot
 * edit, one that is gone, a move to Waiting with no date or blocker); each applied task then goes
 * through the same single-task write as before, in selection order, so each follows its own rules.
 * After any action that skipped tasks one line says how many and why, in the existing toast.
 */
export function useBulkTaskActions({ selectedIds, tasks, canEdit, updateTask, deleteTask }: UseBulkTaskActionsProps) {
  const { t } = useTranslations()
  const { toast } = useToast()
  const [deleteIds, setDeleteIds] = useState<string[] | null>(null)

  const byId = useMemo(() => new Map(tasks.map(task => [task.id, task])), [tasks])

  const sayWhatWasSkipped = useCallback((plan: SelectionPlan) => {
    const line = skippedNoticeLine(plan, t)
    if (line) toast({ title: line, duration: 3000 })
  }, [t, toast])

  /** Plan `action` over the selection, run `write` on each task it reaches, then say what was skipped. */
  const apply = useCallback(async (action: SelectionAction, write: (task: Task) => void | Promise<void>, ids: readonly string[] = selectedIds): Promise<SelectionPlan | null> => {
    const plan = planSelection(action, ids.map(id => {
      const task = byId.get(id)
      return task ? { id, canEdit: canEdit(task) } : { id, found: false }
    }))
    if (!plan) return null
    for (const id of plan.applied) {
      const task = byId.get(id)
      if (task) await write(task)
    }
    sayWhatWasSkipped(plan)
    return plan
  }, [selectedIds, byId, canEdit, sayWhatWasSkipped])

  const setPriority = useCallback((priority: 0 | 1 | 2 | 3) => apply({ kind: "setPriority" }, task => updateTask({ ...task, priority })), [apply, updateTask])

  const dueDate = useCallback((change: (task: Task) => Partial<Task>) => apply({ kind: "setDueDate" }, task => updateTask({ ...task, ...change(task) })), [apply, updateTask])
  const postpone = useCallback(() => dueDate(task => postponeTaskDueDate(task.dueDateTime, !!task.isAllDay)), [dueDate])
  const removeDueDate = useCallback(() => dueDate(() => ({ dueDateTime: null, isAllDay: false })), [dueDate])
  const makeDueDateEarlier = useCallback(() => dueDate(task => shiftTaskDueDate(task.dueDateTime, !!task.isAllDay, -1)), [dueDate])
  const makeDueDateLater = useCallback(() => dueDate(task => shiftTaskDueDate(task.dueDateTime, !!task.isAllDay, 1)), [dueDate])

  const assignToNoOne = useCallback(() => apply({ kind: "setAssignee" }, task => updateTask({ ...task, assigneeId: null })), [apply, updateTask])

  /** Complete them all, or reopen them all when every one is already done. */
  const complete = useCallback(() => {
    const everyOneDone = selectedIds.length > 0 && selectedIds.every(id => byId.get(id)?.completed)
    return apply({ kind: everyOneDone ? "reopen" : "complete" }, task => updateTask({ ...task, completed: !everyOneDone }))
  }, [apply, selectedIds, byId, updateTask])

  /** Delete asks once, with the count; the plan runs when it is confirmed. */
  const requestDelete = useCallback(() => setDeleteIds([...selectedIds]), [selectedIds])

  const deleteDialog = deleteIds ? (
    <ConfirmDialog
      open
      detail={countedCopy(t, "tasks.bulk.deleteConfirm", deleteIds.length)}
      confirmLabel={t("common.delete")}
      testId="bulk-delete-confirm"
      onCancel={() => setDeleteIds(null)}
      onConfirm={() => {
        setDeleteIds(null)
        void apply({ kind: "delete" }, task => deleteTask(task.id), deleteIds)
      }}
    />
  ) : null

  return { setPriority, postpone, removeDueDate, makeDueDateEarlier, makeDueDateLater, assignToNoOne, complete, requestDelete, deleteDialog, apply }
}
