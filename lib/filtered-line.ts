/**
 * The "Filtered" line (ADEV-1707, web half of ADEV-1706): which filters are on, in words, and what
 * Clear does. astrid-core decides all of it (`filteredLine`, docs/CONTRACTS.md there), for a list, a
 * project, My Tasks and a saved filter alike. This file asks, and puts the answer into words.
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

/** Core's line, or null for none: no filter is on, or core has not loaded. */
export function askFilteredLine({ list, live, view, lists, customStates }: FilteredLineInput): FilteredLineAnswer | null {
  return askViewCore({
    kind: "filteredLine",
    list: { name: "", ...readable(list) },
    live: live ? { ...list, name: list.name ?? "", ...readable(live) } : null,
    view,
    lists,
    customStates: customStates ?? null,
  }) as FilteredLineAnswer | null
}

/**
 * Each filter that is on, with its value, one entry for each value of a filter that holds several.
 * Asked of the list view whatever is drawn, because a board leaves Show Tasks out and the same filters
 * are on in both (ADEV-1750).
 */
export function filtersOn(input: FilteredLineInput): string[] {
  const shown = input.live ?? input.list
  const fields = new Set(askFilteredLine({ ...input, view: "list" })?.filters.map(filter => filter.field))
  return [...fields].flatMap(field =>
    (shown[field as ViewFilterKey] ?? "").split(",").map(value => `${field}=${value.trim()}`))
}

export interface FilteredLineWords {
  label: string
  text: string
  /** The whole line for a screen reader. */
  sentence: string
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
  const { clear } = answer
  const words: FilteredLineWords = {
    label: say(answer.labelKey),
    text: answer.textKey ? say(answer.textKey, args) : names[0],
    sentence: say(answer.sentenceKey, args),
    clear: clear && { title: say(clear.titleKey), sentence: say(clear.sentenceKey) },
  }
  return missing ? null : words
}
