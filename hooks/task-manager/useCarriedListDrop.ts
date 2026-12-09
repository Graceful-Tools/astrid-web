import { useCallback } from "react"
import { useToast } from "@/hooks/use-toast"
import { useTranslations } from "@/lib/i18n/client"
import { countedCopy, planSelection, skippedNoticeLine } from "@/lib/selection"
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
 * Core plans which tasks the drop reaches, and a task the person cannot edit is skipped and said
 * so on one line. Each task then moves exactly as a single drop moves it: Shift adds the list,
 * a plain drop makes it the task's only list. Answers true when it took the drop.
 */
export function useCarriedListDrop({ tasks, lists, selectedListId, selectedIds, canEdit, operations, setTasks }: UseCarriedListDropProps) {
  const { t } = useTranslations()
  const { toast } = useToast()

  return useCallback(async (draggedId: string, listId: string, options: { shiftKey: boolean }): Promise<boolean> => {
    if (!selectedIds.includes(draggedId)) return false
    const targetList = lists.find(list => list.id === listId)
    const ops = operations.current
    if (!targetList || targetList.isVirtual || !ops) return false

    const byId = new Map(tasks.map(task => [task.id, task]))
    const plan = planSelection(
      { kind: "addToList" },
      selectedIds.map(id => {
        const task = byId.get(id)
        return task ? { id, canEdit: canEdit(task) } : { id, found: false }
      }),
    )
    if (!plan) return false

    const current = lists.find(list => list.id === selectedListId)
    let moved = 0
    for (const id of plan.applied) {
      const task = byId.get(id)
      if (!task) continue
      const held = new Set((task.lists ?? []).map(list => list.id))
      if (current && !current.isVirtual) held.add(current.id)
      const next = options.shiftKey ? Array.from(new Set([...held, listId])) : [listId]
      if (next.length === held.size && next.every(candidate => held.has(candidate))) continue
      try {
        const updated = await ops.updateTaskLists(id, next, task)
        if (!updated) continue
        const nextLists = lists.filter(list => next.includes(list.id))
        setTasks(prev => prev.map(item => (item.id === id ? { ...item, lists: nextLists } : item)))
        moved += 1
      } catch {
        // The task keeps its lists; the count below does not include it.
      }
    }

    const skipped = skippedNoticeLine(plan, t)
    toast({
      title: moved > 0
        ? countedCopy(t, options.shiftKey ? "tasks.bulk.addedToList" : "tasks.bulk.movedToList", moved, { list: targetList.name })
        : t("tasks.bulk.nothingChanged"),
      ...(skipped ? { description: skipped } : {}),
      duration: 2500,
    })
    return true
  }, [selectedIds, tasks, lists, selectedListId, canEdit, operations, setTasks, t, toast])
}
