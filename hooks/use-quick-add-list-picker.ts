"use client"

/**
 * The quick-add sheet's List row for a project's views (ADEV-930; iOS ADEV-927 is the design,
 * astrid-core CONTRACTS D78 the rule). The flat board, the status board and the list view all
 * ask core the same question — which lists are offered, and which list the new task joins — so
 * they share this hook. A pick holds while the view is open.
 */
import React from "react"
import {
  askNewTask,
  newTaskFallback,
  projectViewCoreReady,
  subscribeProjectViewCore,
} from "@/lib/project-view"
import type { QuickAddListPicker } from "@/lib/quick-add"
import type { TaskList } from "@/types/task"

export interface UseQuickAddListPickerInput {
  projectId: string | null
  lists: TaskList[]
  /** The project's saved board rows; null before they load or when none are saved. */
  savedListIds: string[] | null
  /** The project's lists in row order: the fallback choices before core can answer. */
  rowIds: readonly string[]
  filterInLists?: string | null
  /** The view's saved default list, which core weighs before the fallback. */
  viewDefaultListId?: string | null
  /** The list a task joins when nothing else decides. */
  defaultListId: string | null
}

export function useQuickAddListPicker({
  projectId,
  lists,
  savedListIds,
  rowIds,
  filterInLists,
  viewDefaultListId,
  defaultListId,
}: UseQuickAddListPickerInput): { listId: string | null; listPicker: QuickAddListPicker | undefined } {
  const coreReady = React.useSyncExternalStore(subscribeProjectViewCore, projectViewCoreReady, () => false)
  const [pickedListId, setPickedListId] = React.useState<string | null>(null)
  const newTask = React.useMemo(
    () => (coreReady && projectId
      ? askNewTask({ projectId, savedListIds, lists, pickedListId, filterInLists, defaultListId: viewDefaultListId })
      : null) ?? newTaskFallback(rowIds, pickedListId, defaultListId),
    [coreReady, projectId, savedListIds, lists, pickedListId, filterInLists, viewDefaultListId, rowIds, defaultListId],
  )
  const listsById = React.useMemo(() => new Map(lists.map(list => [list.id, list])), [lists])
  const listPicker = React.useMemo<QuickAddListPicker | undefined>(() => {
    if (!newTask.offersPicker) return undefined
    const choices = newTask.choices.map(id => listsById.get(id)).filter((list): list is TaskList => Boolean(list))
    return choices.length > 1 ? { choices, onPick: setPickedListId } : undefined
  }, [newTask, listsById])
  return { listId: newTask.listId ?? defaultListId, listPicker }
}
