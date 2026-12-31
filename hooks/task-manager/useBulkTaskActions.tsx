import React, { useCallback, useState } from "react"
import dynamic from "next/dynamic"
import { useToast } from "@/hooks/use-toast"
import { useTranslations } from "@/lib/i18n/client"
import { loadWhenOnline } from "@/lib/load-when-online"
import type { BulkShortcut } from "@/lib/bulk-selection-actions"
import type { Task } from "@/types/task"

const BulkDeleteConfirm = dynamic(() => loadWhenOnline(() => import("@/components/bulk-delete-confirm")), { loading: () => null })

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
 * The actions that already work on one task, applied to the whole selection (ADEV-705). Core plans
 * which tasks each reaches and which it skips (lib/bulk-selection-actions, loaded the first time it
 * is needed); each applied task then goes through the same single-task write as before, in
 * selection order. After any action that skipped tasks one line says how many and why.
 */
export function useBulkTaskActions({ selectedIds, tasks, canEdit, updateTask, deleteTask }: UseBulkTaskActionsProps) {
  const { t } = useTranslations()
  const { toast } = useToast()
  const [deleteIds, setDeleteIds] = useState<string[] | null>(null)

  /** A keyboard shortcut or palette command, made on every selected task. */
  const run = useCallback(async (shortcut: BulkShortcut) => {
    const { applyToSelection, shortcutWrite } = await import("@/lib/bulk-selection-actions")
    const { action, change } = shortcutWrite(shortcut, selectedIds, tasks)
    return applyToSelection(action, selectedIds, tasks, canEdit, task => updateTask(change(task)), { t, toast })
  }, [selectedIds, tasks, canEdit, updateTask, t, toast])

  /** Delete asks once, with the count; the plan runs when it is confirmed. */
  const requestDelete = useCallback(() => setDeleteIds([...selectedIds]), [selectedIds])

  const deleteDialog = deleteIds ? (
    <BulkDeleteConfirm
      count={deleteIds.length}
      onCancel={() => setDeleteIds(null)}
      onConfirm={() => {
        setDeleteIds(null)
        void import("@/lib/bulk-selection-actions").then(({ applyToSelection }) =>
          applyToSelection({ kind: "delete" }, deleteIds, tasks, canEdit, task => deleteTask(task.id), { t, toast }))
      }}
    />
  ) : null

  return { run, requestDelete, deleteDialog }
}
