"use client"

/**
 * One thin line above the tasks, only while filters are on (ADEV-1707):
 *
 *   Filtered: High priority, Assigned to me                Clear
 *
 * The same line for a list, a project, My Tasks and a saved filter, in list and board view. When it
 * shows, what it says and what Clear does are astrid-core's (`lib/filtered-line.ts`). The caller says
 * which view it is over and where that view saves its filters.
 */
import React from "react"
import { useCoreWords } from "@/hooks/use-core-words"
import { useProjectCustomStates } from "@/hooks/useProjectCustomStates"
import { askFilteredLine, filteredLineWords, type FilteredView, type ViewFilters } from "@/lib/filtered-line"
import { projectViewCoreReady, subscribeProjectViewCore } from "@/lib/project-view"
import type { TaskList } from "@/types/task"

export interface FilteredLineProps {
  /** The view as saved: a list, or a project's or My Tasks' view in a list's shape. */
  list: FilteredView
  /** The filters on screen, where the surface holds some it has not saved. */
  live?: ViewFilters
  view: "list" | "board"
  lists: readonly TaskList[]
  /** The project whose board states "Board state" counts. */
  projectId?: string | null
  isOneColumn?: boolean
  onOpenSortFilters: () => void
  /** Saves these filters and nothing else, so the sort stays. */
  onClear: (changes: ViewFilters) => void
  /** Returns to the list's default view. Only a list has one. */
  onReturnToDefault?: () => void
}

export function FilteredLine({
  list, live, view, lists, projectId, isOneColumn = false, onOpenSortFilters, onClear, onReturnToDefault,
}: FilteredLineProps) {
  const customStates = useProjectCustomStates(projectId)
  const coreReady = React.useSyncExternalStore(subscribeProjectViewCore, projectViewCoreReady, () => false)
  const answer = React.useMemo(
    () => (coreReady ? askFilteredLine({ list, live, view, lists, customStates }) : null),
    [coreReady, list, live, view, lists, customStates],
  )
  const word = useCoreWords(Boolean(answer))
  const words = answer && filteredLineWords(answer, word)
  if (!words) return null

  const clear = () => {
    const action = answer.clear?.action
    if (action?.kind === "changes") onClear(action.changes)
    else if (action) onReturnToDefault?.()
  }

  // A wide list view has the add box above, which brings its own space; a phone's board has none below.
  const margin = isOneColumn ? (view === "board" ? "mx-2 my-2" : "mx-2 mt-2") : view === "board" ? "mx-4 mt-3" : "mx-4"
  return (
    <div
      className={`flex shrink-0 items-center gap-2 rounded-md border theme-border theme-bg-secondary px-3 text-sm ${margin}`}
      data-testid="filtered-line"
    >
      <button
        type="button"
        className="min-w-0 flex-1 truncate py-1.5 text-left theme-text-secondary"
        aria-label={words.sentence}
        aria-haspopup="dialog"
        data-testid="filtered-line-words"
        onClick={onOpenSortFilters}
      >
        <span className="font-semibold theme-text-primary">{words.label}</span> {words.text}
      </button>
      {words.clear && (
        // The bar is thinner than a finger, so the button's touch area reaches past it.
        <button
          type="button"
          className="relative z-1 shrink-0 py-1.5 font-semibold text-brand hover:text-brand-hover after:absolute after:left-1/2 after:top-1/2 after:h-full after:w-full after:min-h-hit-target after:min-w-hit-target after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']"
          aria-label={words.clear.sentence}
          data-testid="filtered-line-clear"
          onClick={clear}
        >
          {words.clear.title}
        </button>
      )}
    </div>
  )
}
