import { useCallback } from "react"
import { useToast } from "@/hooks/use-toast"
import { useTranslations } from "@/lib/i18n/client"
import type { Task, TaskList } from "@/types/task"
import type { TaskOperationsRef } from "./useTaskDragDrop"

export interface UseCarriedListDropProps {
  tasks: readonly Task[]
  lists: readonly TaskList[]
  selectedListId: string
  /** The several selected tasks in selection order (empty unless there are several). */
  selectedIds: readonly string[]
  canEdit: (task: Task) => boolean
  operations: TaskOperationsRef
  setTasks: React.Dispatch<React.SetStateAction<Task[]>>
}

/**
 * Dragging one of several selected tasks onto a list in the sidebar carries the rest (ADEV-705).
 * Core plans which tasks the drop reaches (lib/bulk-selection-actions), and a task the person
 * cannot edit is skipped and said so on one line. Each task then moves exactly as a single drop
 * moves it: Shift adds the list, a plain drop makes it the task's only list. Answers true when it
 * took the drop.
 */
export function useCarriedListDrop({ tasks, lists, selectedListId, selectedIds, canEdit, operations, setTasks }: UseCarriedListDropProps) {
  const { t } = useTranslations()
  const { toast } = useToast()

  return useCallback(async (draggedId: string, listId: string, options: { shiftKey: boolean }): Promise<boolean> => {
    if (!selectedIds.includes(draggedId)) return false
    const list = lists.find(candidate => candidate.id === listId)
    const ops = operations.current
    if (!list || list.isVirtual || !ops) return false
    const { dropSelectionOnList } = await import("@/lib/bulk-selection-actions")
    return dropSelectionOnList(
      selectedIds,
      { list, add: options.shiftKey, currentListId: selectedListId },
      tasks,
      lists,
      canEdit,
      ops.updateTaskLists,
      setTasks,
      { t, toast },
    )
  }, [selectedIds, tasks, lists, selectedListId, canEdit, operations, setTasks, t, toast])
}
