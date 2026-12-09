import { useCallback } from "react"
import { useToast } from "@/hooks/use-toast"
import { useTranslations } from "@/lib/i18n/client"
import type { Task, TaskList, User } from "@/types/task"
import { useBulkSelectedIds } from "./bulk-selection-context"

/**
 * Dragging one selected card onto a column carries the rest of the selection (ADEV-705). Answers
 * true when it took the drop; false leaves the ordinary one-card move to the caller. Core plans
 * which cards the move reaches (lib/bulk-selection-actions): one the person cannot edit, or a move
 * into Waiting for a task with no date, is skipped and said so on one line. Each card then moves
 * exactly as a single drop does. If core cannot answer, the dragged card moves alone.
 */
export function useCarriedColumnMove({ tasks, lists, currentUser }: { tasks: readonly Task[]; lists: readonly TaskList[]; currentUser?: User | null }) {
  const selected = useBulkSelectedIds()
  const { t } = useTranslations()
  const { toast } = useToast()

  return useCallback((draggedId: string, column: { id: string }, move: (task: Task) => void): boolean => {
    if (!selected.includes(draggedId)) return false
    void import("@/lib/bulk-selection-actions").then(({ moveSelectionToColumn }) => {
      if (moveSelectionToColumn(selected, column, tasks, lists, currentUser, move, { t, toast })) return
      const dragged = tasks.find(task => task.id === draggedId)
      if (dragged) move(dragged)
    })
    return true
  }, [selected, tasks, lists, currentUser, t, toast])
}
