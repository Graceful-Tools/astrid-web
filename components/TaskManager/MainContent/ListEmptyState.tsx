"use client"

import { AstridEmptyState } from "@/components/ui/astrid-empty-state"
import { FirstLoadGate } from "../FirstLoadGate"
import { useComposerAnswer } from "@/hooks/use-composer-answer"
import { useSurfaceState } from "@/hooks/use-first-load"
import { emptyStateAnswer, emptySystemListFor, webKeyForEmptyMessage } from "@/lib/empty-state-rule"
import { getAllListMembers } from "@/lib/list-member-utils"
import { filtersHideTasks } from "@/lib/filters-hide-tasks"
import type { CompletionFilterMode } from "@/lib/recently-completed-window"
import type { Task, TaskList } from "@/types/task"

interface ListEmptyStateProps {
  selectedListId: string
  /** The viewer's own lists. */
  lists: TaskList[]
  /** The list on screen, when it is not one of the viewer's own (a followed public list). */
  openList?: TaskList | null
  isViewingFromFeatured?: boolean
  /** What is being searched for, if anything. */
  search?: string
  /** Whether a filter is on, and the completion filter in use. */
  filterOn?: boolean
  completion?: CompletionFilterMode
  /** Every task the app holds, for whether a filter hides any of this list's. */
  tasks?: Task[]
  currentUserId?: string
}

/**
 * What a list with no tasks to draw says (ADEV-952): astrid-core's `emptyState` rule answers, the
 * words are the locale's. Loaded lazily (MainContent): it draws only when a list has no tasks, and
 * the first load is at its ceiling. Until the tasks have been read, FirstLoadGate answers instead
 * (ADEV-1328).
 */
export function ListEmptyState({
  selectedListId, lists, openList, isViewingFromFeatured, search, filterOn = false, completion = "default", tasks = [], currentUserId = "",
}: ListEmptyStateProps) {
  // The add box's own answer, so nobody without the box is asked to add a task (ADEV-1534).
  const { canAdd } = useComposerAnswer({ surface: "list", listId: selectedListId, lists, openList, userId: currentUserId })
  const list = lists.find(item => item.id === selectedListId)
  const filtered = filterOn && filtersHideTasks({ tasks, selectedListId, list, userId: currentUserId, completion })
  const surface = useSurfaceState({ listId: selectedListId, lists, search, hasTasks: false, filtered })
  const answer = emptyStateAnswer({
    surface: "list",
    system: emptySystemListFor(selectedListId),
    public: list?.privacy === "PUBLIC",
    // At least 1 for one of the viewer's own lists, 0 for one they do not belong to.
    memberCount: list ? Math.max(1, getAllListMembers(list).length) : 0,
    featured: isViewingFromFeatured,
    listName: list?.name,
    canAdd,
    filtered: surface.state === "filtered",
  })
  return (
    <FirstLoadGate surface={surface}>
      <AstridEmptyState
        messageKey={webKeyForEmptyMessage(answer.messageKey)}
        listName={answer.listName}
        isViewingFromFeatured={isViewingFromFeatured}
      />
    </FirstLoadGate>
  )
}
