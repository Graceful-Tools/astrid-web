import { useCallback } from "react"
import { useToast } from "@/hooks/use-toast"
import { useTranslations } from "@/lib/i18n/client"
import { canUserEditTask } from "@/lib/list-permissions"
import { planSelection, skippedNoticeLine } from "@/lib/selection"
import { WAITING_ROLE } from "@/lib/waiting-rules"
import type { Task, TaskList, User } from "@/types/task"
import { useBulkSelectedIds } from "./bulk-selection-context"

/** A task with a date still to come has a reason to wait; a blocker is not on the client's task. */
const hasFutureDate = (task: Task) => {
  const due = task.dueDateTime ? new Date(task.dueDateTime).getTime() : NaN
  return Number.isFinite(due) && due > Date.now()
}

/**
 * Dragging one selected card onto a column carries the rest of the selection (ADEV-705). Answers
 * true when it took the drop; false leaves the ordinary one-card move to the caller. Core plans
 * which cards the move reaches: one the person cannot edit, or a move into Waiting for a task with
 * no date, is skipped and said so on one line. Each card then moves exactly as a single drop does.
 */
export function useCarriedColumnMove({ tasks, lists, currentUser }: { tasks: readonly Task[]; lists: readonly TaskList[]; currentUser?: User | null }) {
  const selected = useBulkSelectedIds()
  const { t } = useTranslations()
  const { toast } = useToast()

  return useCallback((draggedId: string, column: { id: string }, move: (task: Task) => void): boolean => {
    if (!selected.includes(draggedId)) return false
    const byId = new Map(tasks.map(task => [task.id, task]))
    const plan = planSelection(
      { kind: "moveToColumn", waiting: column.id === WAITING_ROLE },
      selected.map(id => {
        const task = byId.get(id)
        if (!task) return { id, found: false }
        const list = task.lists?.[0] ?? lists[0]
        return {
          id,
          canEdit: list && currentUser ? canUserEditTask(currentUser, task, list) : true,
          hasWaitCondition: hasFutureDate(task),
        }
      }),
    )
    if (!plan) return false
    for (const id of plan.applied) {
      const task = byId.get(id)
      if (task) move(task)
    }
    const line = skippedNoticeLine(plan, t)
    if (line) toast({ title: line, duration: 3000 })
    return true
  }, [selected, tasks, lists, currentUser, t, toast])
}
