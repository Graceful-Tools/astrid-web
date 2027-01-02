"use client"

/**
 * One thin line above the tasks, only while filters are on (ADEV-1707):
 *
 *   Filtered: High priority, Assigned to me         Hide   Clear
 *
 * The same line for a list, a project, My Tasks and a saved filter, in list and board view. When it
 * shows, what it says, what Clear does and when a hidden one returns are astrid-core's
 * (`lib/filtered-line.ts`). The caller says which view it is over and where that view saves its filters.
 * Hide puts the line away in this browser and leaves the filters on (ADEV-1750,
 * `hooks/use-filtered-line-hidden.ts`).
 */
import React from "react"
import { useCoreWords } from "@/hooks/use-core-words"
import { useFilteredLineHidden } from "@/hooks/use-filtered-line-hidden"
import { useProjectCustomStates } from "@/hooks/useProjectCustomStates"
import { askFilteredLine, askFilteredLineHidden, filteredLineWords, type FilteredView, type ViewFilters } from "@/lib/filtered-line"
import { projectViewCoreReady, subscribeProjectViewCore } from "@/lib/project-view"
import type { TaskList } from "@/types/task"

// The bar is thinner than a finger, so a button's touch area reaches past it.
const BUTTON = "relative z-1 shrink-0 py-1.5 font-semibold after:absolute after:left-1/2 after:top-1/2 after:h-full after:w-full after:min-h-hit-target after:min-w-hit-target after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']"

export interface FilteredLineProps {
  /** The list, project or My Tasks this is over: what Hide is remembered for. */
  viewKey: string
  /** False while that view's filters are still being read. */
  loaded?: boolean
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
  viewKey, loaded = true, list, live, view, lists, projectId, isOneColumn = false, onOpenSortFilters, onClear, onReturnToDefault,
}: FilteredLineProps) {
  const customStates = useProjectCustomStates(projectId)
  const coreReady = React.useSyncExternalStore(subscribeProjectViewCore, projectViewCoreReady, () => false)
  const input = React.useMemo(() => ({ list, live, view, lists, customStates }), [list, live, view, lists, customStates])
  const answer = React.useMemo(() => (coreReady ? askFilteredLine(input) : null), [coreReady, input])
  const askHidden = React.useCallback(
    (kept: readonly string[]) => (coreReady ? askFilteredLineHidden(input, kept) : null),
    [coreReady, input],
  )
  const word = useCoreWords(Boolean(answer))
  const words = answer && filteredLineWords(answer, word)
  const { hidden, hide } = useFilteredLineHidden({ viewKey, ask: askHidden, loaded, drawable: Boolean(words) })
  if (!answer || !words || hidden) return null

  const clear = () => {
    const action = answer.clear?.action
    if (action?.kind === "changes") onClear(action.changes)
    else if (action) onReturnToDefault?.()
  }

  // A phone's board starts right at its columns, with no space of its own.
  const margin = isOneColumn ? (view === "board" ? "mx-2 my-2" : "mx-2 mt-2") : "mx-4 mt-3"
  return (
    <div
      className={`flex shrink-0 items-center gap-4 rounded-md border theme-border theme-bg-secondary px-3 text-sm ${margin}`}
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
      <button
        type="button"
        className={`${BUTTON} theme-text-secondary`}
        aria-label={words.hide.sentence}
        data-testid="filtered-line-hide"
        onClick={() => hide(answer.hide.remember)}
      >
        {words.hide.title}
      </button>
      {words.clear && (
        <button
          type="button"
          className={`${BUTTON} text-brand hover:text-brand-hover`}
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
