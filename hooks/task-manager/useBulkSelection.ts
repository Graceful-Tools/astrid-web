import { useCallback, useEffect, useMemo, useState } from "react"
import { useSelectedProjectId } from "@/hooks/use-selected-project"
import type { SelectionGesture, SelectionState } from "@/lib/selection"

export interface UseBulkSelectionProps {
  /** The single selected task (`selectedTaskId`): the focus, which the detail pane shows. */
  focusId: string
  setFocusId: (id: string) => void
  /** Every task loaded, and the ones the list shows after its filters. */
  tasks: readonly { id: string }[]
  filteredTasks: readonly { id: string }[]
}

export interface UseBulkSelectionReturn {
  /** The selected tasks, in selection order. One id when nothing is extended; empty when none. */
  selectedIds: string[]
  isMultiple: boolean
  /**
   * Make a gesture (ADEV-705). Moves `selectedTaskId` to the new focus and answers the new
   * selection; null when core cannot answer, and then nothing changes.
   */
  gesture: (gesture: SelectionGesture, displayedIds?: readonly string[], visibleIds?: readonly string[]) => Promise<SelectionState | null>
}

const single = (id: string): SelectionState => ({ ids: id ? [id] : [], anchor: id || null, focus: id || null })

/**
 * Bulk edit grows the selection from one task to several; it is not a mode (ADEV-705, core's
 * `selection` rule). The single `selectedTaskId` stays the source of truth for the detail pane and
 * every existing setter, so the extended selection is only believed while its focus is that task:
 * any other way of selecting (a plain click, j/k, opening a link) returns to one without anyone
 * having to reset this. The rule itself (lib/selection) loads with the first gesture.
 */
export function useBulkSelection({ focusId, setFocusId, tasks, filteredTasks }: UseBulkSelectionProps): UseBulkSelectionReturn {
  const [extended, setExtended] = useState<SelectionState | null>(null)
  const current = extended && extended.focus === focusId ? extended : single(focusId)

  // The project board draws every task of the project, not the filtered list, so a selection made
  // there is only pruned of tasks that no longer exist.
  const projectBoardOpen = Boolean(useSelectedProjectId())
  const displayedIds = useMemo(() => (projectBoardOpen ? tasks : filteredTasks)?.map(task => task.id) ?? [], [projectBoardOpen, tasks, filteredTasks])

  // A re-sort keeps the selection by id; a task that left the view (a filter, a completion) drops out.
  useEffect(() => {
    if (!extended || extended.ids.length < 2) return
    let live = true
    void import("@/lib/selection").then(({ stepSelection }) => {
      const pruned = stepSelection(extended, { kind: "refresh" }, displayedIds)
      if (live && pruned && pruned.ids.join() !== extended.ids.join()) setExtended(pruned)
    })
    return () => { live = false }
  }, [extended, displayedIds])

  const gesture = useCallback<UseBulkSelectionReturn["gesture"]>(async (next, displayed = displayedIds, visible) => {
    const { stepSelection } = await import("@/lib/selection")
    const answer = stepSelection(current, next, displayed, visible)
    if (!answer) return null
    setExtended(answer)
    setFocusId(answer.focus ?? "")
    return answer
  }, [current, displayedIds, setFocusId])

  return { selectedIds: current.ids, isMultiple: current.ids.length > 1, gesture }
}
