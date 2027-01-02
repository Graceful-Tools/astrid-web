"use client"

/**
 * The "Filtered" line over a list, a saved filter, My Tasks and the other system lists (ADEV-1707).
 * `FilteredLine` draws it, for a project too. This says which view is open and where its filters are
 * saved: a list's on the list, My Tasks' in the person's preferences, another system list's nowhere.
 * Loaded lazily (MainContent), because the first load is at its ceiling.
 */
import React, { useContext } from "react"
import { FilteredLine } from "@/components/list-settings/FilteredLine"
import { ListDefaultViewContext } from "@/hooks/list-default-view-context"
import type { FilteredView, ViewFilters } from "@/lib/filtered-line"
import { isSystemListId } from "@/lib/list-permissions"
import { savedAssigneeFilter, savedDueDateFilter, savedPriorityFilter } from "@/lib/saved-list-filters"
import { formatHiddenStatuses, parseHiddenStatuses } from "@/lib/status-filter"
import { VIEW_NO_FILTER, viewFilterValues } from "@/lib/view-filters"
import type { TaskList } from "@/types/task"
import type { ListFilterState } from "./list-filter-state"

/** My Tasks as core names it (`filters::my_tasks::VIRTUAL_ID`), which makes its filters the person's own. */
const MY_TASKS_VIEW = { id: "virtual:my-tasks", isVirtual: true }

const same = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((item, i) => item === b[i])

/** The filters on screen in a list's words. One that is as saved keeps the saved word. */
function liveFilters(filters: ListFilterState["filters"], saved: ViewFilters, currentUserId?: string): ViewFilters {
  const { priority, assignee, dueDate, completed, hiddenStatuses = [] } = filters
  const person = assignee[0] === currentUserId ? "current_user" : assignee[0]
  return {
    ...saved,
    filterCompletion: completed,
    filterPriority: same(priority, savedPriorityFilter(saved.filterPriority)) ? saved.filterPriority : priority.join(",") || null,
    filterAssignee: same(assignee, savedAssigneeFilter(saved.filterAssignee, currentUserId)) ? saved.filterAssignee : person ?? null,
    filterDueDate: dueDate === savedDueDateFilter(saved.filterDueDate) ? saved.filterDueDate : dueDate,
    filterHiddenStatuses: same(hiddenStatuses, parseHiddenStatuses(saved.filterHiddenStatuses))
      ? saved.filterHiddenStatuses
      : formatHiddenStatuses(hiddenStatuses),
  }
}

interface ListFilteredLineProps {
  selectedListId: string
  /** The viewer's own lists. Somebody else's public list has no filters of theirs, so no line. */
  lists: TaskList[]
  filterState: ListFilterState
  boardMode: boolean
  isOneColumn: boolean
  currentUserId?: string
  onListUpdate: (list: TaskList) => Promise<void>
  onOpenSettings: (listId: string) => void
  onOpenSortFilters: (listId: string) => void
}

export function ListFilteredLine({
  selectedListId, lists, filterState, boardMode, isOneColumn, currentUserId, onListUpdate, onOpenSettings, onOpenSortFilters,
}: ListFilteredLineProps) {
  const onDefaultView = useContext(ListDefaultViewContext)
  const { filters, myTasks } = filterState
  const isMyTasks = selectedListId === "my-tasks"
  const isSystem = isSystemListId(selectedListId)
  const list = isSystem ? undefined : lists.find(item => item.id === selectedListId)

  const saved = React.useMemo<FilteredView | undefined>(() => {
    if (isMyTasks) return { ...MY_TASKS_VIEW, ...myTasks.values, filterPriority: filters.priority.join(",") || null }
    return list ?? (isSystem ? { id: selectedListId } : undefined)
  }, [isMyTasks, isSystem, myTasks.values, filters.priority, list, selectedListId])
  const live = React.useMemo(
    () => (isMyTasks || !saved ? undefined : liveFilters(filters, saved, currentUserId)),
    [isMyTasks, filters, saved, currentUserId],
  )

  // A search looks through every list, and not every filter applies to what it finds.
  if (!saved || filters.search.trim()) return null

  const clear = (changes: ViewFilters) => {
    if (isMyTasks) {
      // A cleared filter reads as "not filtering", which is what the preferences hold for none.
      myTasks.onChange(Object.fromEntries(
        Object.entries(changes).map(([key, value]) => [key, value ?? VIEW_NO_FILTER[key as keyof typeof VIEW_NO_FILTER]]),
      ))
      return
    }
    const next = viewFilterValues({ ...live, ...changes })
    if ("filterCompletion" in changes) filterState.setCompleted(next.filterCompletion)
    if ("filterPriority" in changes) filterState.setPriority(savedPriorityFilter(next.filterPriority))
    if ("filterAssignee" in changes) filterState.setAssignee(savedAssigneeFilter(next.filterAssignee, currentUserId))
    if ("filterDueDate" in changes) filterState.setDueDate(savedDueDateFilter(next.filterDueDate))
    if ("filterHiddenStatuses" in changes) filterState.setHiddenStatuses?.(parseHiddenStatuses(next.filterHiddenStatuses))
    if (list) void onListUpdate({ ...list, ...changes } as TaskList)
  }

  return (
    <FilteredLine
      viewKey={selectedListId}
      loaded={!isMyTasks || !myTasks.loading}
      list={saved}
      live={live}
      view={boardMode ? "board" : "list"}
      lists={lists}
      projectId={list?.projectId}
      isOneColumn={isOneColumn}
      onOpenSortFilters={() => (isSystem ? onOpenSettings : onOpenSortFilters)(selectedListId)}
      onClear={clear}
      onReturnToDefault={() => void onDefaultView?.(selectedListId, "return")}
    />
  )
}
