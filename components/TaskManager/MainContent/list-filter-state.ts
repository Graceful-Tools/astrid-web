import type { MyTasksSortAndFilters } from "../../fixed-list-settings-popover"

/** What MainContent reads of `useFilterState`: the open list's filters and how they change. */
export interface ListFilterState {
  filters: {
    search: {
      trim: () => string
    }
    priority: any
    assignee: any
    dueDate: any
    completed: any
    hiddenStatuses?: string[]
    sortBy: any
  }
  setHiddenStatuses?: (value: string[]) => void
  setPriority: (value: any) => void
  setAssignee: (value: any) => void
  setDueDate: (value: any) => void
  setCompleted: (value: any) => void
  setSortBy: (value: any) => void
  hasActiveFilters: boolean
  /** A filter is on; the sort is not one. */
  isFiltered?: boolean
  clearAllFilters: () => void
  myTasks: MyTasksSortAndFilters
}
