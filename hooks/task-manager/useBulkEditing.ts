import { useCallback } from "react"
import { scrollBehavior } from "@/lib/design/reduced-motion"
import { canUserEditTask } from "@/lib/list-permissions"
import type { Task, TaskList, User } from "@/types/task"
import type { UseBulkSelectionReturn } from "./useBulkSelection"
import { useBulkTaskActions } from "./useBulkTaskActions"
import { useCarriedListDrop } from "./useCarriedListDrop"
import type { TaskOperationsRef } from "./useTaskDragDrop"

const NO_TASK_IDS: readonly string[] = []

export interface UseBulkEditingProps {
  selection: UseBulkSelectionReturn
  selectedTaskId: string
  tasks: Task[]
  lists: TaskList[]
  selectedListId: string
  user?: User | null
  updateTask: (task: Task) => void | Promise<void>
  deleteTask: (taskId: string) => void | Promise<void>
  operations: TaskOperationsRef
  setTasks: React.Dispatch<React.SetStateAction<Task[]>>
  /** The drag hook reads the drop through this ref: it is built before the selection exists. */
  carriedListDropRef: { current: ReturnType<typeof useCarriedListDrop> | null }
}

/**
 * Everything that acts on a selection of several tasks (ADEV-705), beside the selection itself
 * (`useBulkSelection`): the shortcut actions, Shift+arrow and Escape, one confirmation for delete,
 * and dragging the selection onto a list.
 */
export function useBulkEditing({ selection, selectedTaskId, tasks, lists, selectedListId, user, updateTask, deleteTask, operations, setTasks, carriedListDropRef }: UseBulkEditingProps) {
  const canEdit = useCallback((task: Task) => {
    const list = task.lists?.[0] || lists.find(candidate => candidate.id === selectedListId)
    if (!list) return true
    return user ? canUserEditTask(user, task, list) : false
  }, [lists, selectedListId, user])

  carriedListDropRef.current = useCarriedListDrop({
    tasks,
    lists,
    selectedListId,
    selectedIds: selection.isMultiple ? selection.selectedIds : NO_TASK_IDS,
    canEdit,
    operations,
    setTasks,
  })

  const actions = useBulkTaskActions({ selectedIds: selection.selectedIds, tasks, canEdit, updateTask, deleteTask })

  // Shift+arrow grows the selection a task at a time.
  const handleExtendSelection = useCallback((direction: "up" | "down") => {
    void selection.gesture({ kind: "step", direction }).then(next => {
      if (!next?.focus) return
      requestAnimationFrame(() => {
        document.querySelector(`[data-task-id="${next.focus}"]`)?.scrollIntoView({ behavior: scrollBehavior(), block: "nearest", inline: "nearest" })
      })
    })
  }, [selection])

  /** Escape returns several to one. True when it did, so the key is only taken when there was something to collapse. */
  const handleClearSelection = useCallback(() => {
    if (!selection.isMultiple) return false
    void selection.gesture({ kind: "clear" })
    return true
  }, [selection])

  /** Delete asks once, with the count, when several are selected. */
  const handleDeleteSelection = useCallback(() => {
    if (selection.isMultiple) actions.requestDelete()
    else if (selectedTaskId) void deleteTask(selectedTaskId)
  }, [selection.isMultiple, actions, selectedTaskId, deleteTask])

  return { actions, handleExtendSelection, handleClearSelection, handleDeleteSelection }
}
