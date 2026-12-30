"use client"

import type { ReactNode } from "react"
import { FirstLoadGate } from "@/components/TaskManager/FirstLoadGate"
import { AstridEmptyState } from "@/components/ui/astrid-empty-state"
import { useComposerAnswer } from "@/hooks/use-composer-answer"
import { useSurfaceState } from "@/hooks/use-first-load"
import { emptyStateAnswer, webKeyForEmptyMessage } from "@/lib/empty-state-rule"
import type { QuickAddListPicker } from "@/lib/quick-add"
import type { TaskList } from "@/types/task"

const NO_LISTS: TaskList[] = []

interface ProjectEmptyStateProps {
  listCount: number
  /** Whether a filter hides the project's tasks; a project with none is not filtered (ADEV-1519). */
  filtered?: boolean
  /** Where a new task would go, as the add box is told it. Left out where there is no list to add to. */
  lists?: TaskList[]
  newTaskListId?: string | null
  listPicker?: QuickAddListPicker
  currentUserId?: string
  children?: ReactNode
}

/**
 * What an empty project says, on its list and its board alike (ADEV-952): the words and the art are
 * astrid-core's `emptyState` rule, the same as a list's. A project with no lists says so; with
 * lists and no tasks, it says that. Until the tasks have loaded once, FirstLoadGate answers
 * instead, and `children` (a surface's own hint beneath) wait with the words (ADEV-1328).
 */
export function ProjectEmptyState({
  listCount, filtered, lists = NO_LISTS, newTaskListId, listPicker, currentUserId, children,
}: ProjectEmptyStateProps) {
  // The add box's own answer: true when any of the project's lists takes a task (ADEV-1534).
  const { canAdd } = useComposerAnswer({ surface: "project", listId: newTaskListId, lists, listPicker, userId: currentUserId })
  const surface = useSurfaceState({ hasTasks: false, filtered })
  const answer = emptyStateAnswer({ surface: "project", listCount, canAdd, filtered: surface.state === "filtered" })
  return (
    <FirstLoadGate surface={surface}>
      <AstridEmptyState messageKey={webKeyForEmptyMessage(answer.messageKey)} />
      {children}
    </FirstLoadGate>
  )
}
