/**
 * The "Filtered" line (ADEV-1707, web half of ADEV-1706): which filters are on, in words, what Clear
 * does, and when a line somebody hid comes back (ADEV-1753). astrid-core decides all of it
 * (`filteredLine` and `filteredLineHidden`, docs/CONTRACTS.md there), for a list, a project, My Tasks
 * and a saved filter alike. This file asks, and puts the answer into words.
 */
import { askViewCore } from "@/lib/project-view"
import { readableHiddenStatuses } from "@/lib/status-filter"
import type { ViewFilterKey } from "@/lib/view-filters"
import type { TaskList } from "@/types/task"

/** A view's filters under the names a list has them; `null` or absent is "not filtering". */
export type ViewFilters = { [K in ViewFilterKey]?: string | null }

/** What the line is about: a list, or a project's or My Tasks' saved view in a list's shape. */
export type FilteredView = ViewFilters & Pick<TaskList, "id"> & Partial<Omit<TaskList, ViewFilterKey | "id">>

interface FilterName {
  field: string
  titleKey?: string
  title?: string
  shown?: number
  total?: number
}

export interface FilteredLineAnswer {
  labelKey: string
  filters: FilterName[]
  textKey?: string
  moreCount?: number
  sentenceKey: string
  /** `remember` is what to keep for this view after a tap and hand back to core. Nothing here reads it. */
  hide: { titleKey: string; sentenceKey: string; remember: string[] }
  clear?: {
    titleKey: string
    sentenceKey: string
    action: { kind: "changes"; changes: ViewFilters } | { kind: "returnToDefaultView" }
  }
}

export interface FilteredLineInput {
  /** The view as saved for this person. */
  list: FilteredView
  /** The filters on screen, where the surface holds some it has not saved. */
  live?: ViewFilters
  view: "list" | "board"
  /** The lists and people a filter can name. */
  lists: readonly TaskList[]
  customStates: unknown
}

const readable = <T extends ViewFilters>(view: T): T =>
  ({ ...view, filterHiddenStatuses: readableHiddenStatuses(view.filterHiddenStatuses) })

const viewAsked = (list: FilteredView, live?: ViewFilters) => ({
  list: { name: "", ...readable(list) },
  live: live ? { ...list, name: list.name ?? "", ...readable(live) } : null,
})

/** Core's line, or null for none: no filter is on, or core has not loaded. */
export function askFilteredLine({ list, live, view, lists, customStates }: FilteredLineInput): FilteredLineAnswer | null {
  return askViewCore({
    kind: "filteredLine",
    ...viewAsked(list, live),
    view,
    lists,
    customStates: customStates ?? null,
  }) as FilteredLineAnswer | null
}

/** Whether a line somebody hid stays hidden, and what to keep for the view from now on. */
export interface HiddenLineAnswer {
  hidden: boolean
  remember: string[]
}

/** Core's answer for what was `kept` when the line was hidden, or null if core has not loaded. */
export function askFilteredLineHidden(
  { list, live }: Pick<FilteredLineInput, "list" | "live">,
  kept: readonly string[],
): HiddenLineAnswer | null {
  return askViewCore({ kind: "filteredLineHidden", ...viewAsked(list, live), hidden: kept }) as HiddenLineAnswer | null
}

export interface FilteredLineWords {
  label: string
  text: string
  /** The whole line for a screen reader. */
  sentence: string
  hide: { title: string; sentence: string }
  clear?: { title: string; sentence: string }
}

/** The line in words, or null while any of them has not loaded. */
export function filteredLineWords(
  answer: FilteredLineAnswer,
  word: (coreKey: string) => string | null,
): FilteredLineWords | null {
  let missing = false
  const say = (key: string, args: Record<string, string | number | undefined> = {}) => {
    const text = word(key)
    if (text === null) missing = true
    return (text ?? "").replace(/\{(\w+)\}/g, (whole, name: string) => String(args[name] ?? whole))
  }
  const names = answer.filters.map(({ titleKey, title, shown, total }) =>
    titleKey ? say(titleKey, { name: title, list: title, shown, total }) : title ?? "")
  const args = { first: names[0], second: names[1], count: answer.moreCount }
  const { hide, clear } = answer
  const words: FilteredLineWords = {
    label: say(answer.labelKey),
    text: answer.textKey ? say(answer.textKey, args) : names[0],
    sentence: say(answer.sentenceKey, args),
    hide: { title: say(hide.titleKey), sentence: say(hide.sentenceKey) },
    clear: clear && { title: say(clear.titleKey), sentence: say(clear.sentenceKey) },
  }
  return missing ? null : words
}
