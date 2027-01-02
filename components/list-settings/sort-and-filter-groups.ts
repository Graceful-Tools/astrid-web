/**
 * What Sort & Filters offers, asked of astrid-core (ADEV-1450): which filters there are, their
 * choices and their order, for a list and My Tasks (`listFilterOptions`) and for a project
 * (`projectViewFilterOptions`). `SortAndFilterRows` draws whatever comes back, so a choice core adds
 * is on all three with no change here.
 *
 * Until the browser build has loaded, and whenever it cannot answer, {@link fallbackGroups} gives
 * the same rows. tests/lib/sort-and-filter-groups-adev-1450.test.ts holds the two together.
 */
import { inListsFilterFor, inListsFilterListId } from "@/lib/in-lists-filter"
import { MY_TASKS_INCLUDE_ASSIGNED_VALUES } from "@/lib/my-tasks-preferences"
import { askViewCore } from "@/lib/project-view"
import { formatHiddenStatuses, parseHiddenStatuses, readableHiddenStatuses, toggleHiddenStatus } from "@/lib/status-filter"
import { boardColumnsFor } from "@/lib/task-status"
import type { ViewFilterValues } from "@/lib/view-filters"
import {
  ASSIGNED_BY_FILTER_OPTIONS,
  ASSIGNEE_FILTER_OPTIONS,
  COMPLETION_FILTER_OPTIONS,
  DUE_DATE_FILTER_OPTIONS,
  IN_LISTS_FILTER_OPTIONS,
  PRIORITY_FILTER_OPTIONS,
  PROJECT_SORT_BY_OPTIONS,
  REPEATING_FILTER_OPTIONS,
  SORT_BY_OPTIONS,
  visibleOptions,
  type FilterOption,
} from "./filter-options"

/** Every value the rows show, under the names a list and a project view both save them. */
export interface SortAndFilterValues extends ViewFilterValues {
  sortBy: string
  /** My Tasks only: "Assigned to me by others" (ADEV-1741). */
  includeAssigned?: string
}

/** Core's `FilterPick`. */
export interface FilterPick {
  value: string
  titleKey: string
  /** What `titleKey` interpolates: a list's name. */
  title?: string
  isSelected: boolean
}

/** Core's `FilterToggles`: a multi-select's switches, each with the whole value a tap writes. */
export interface FilterToggles {
  toggles: { id: string; title: string; isShown: boolean; value: string | null }[]
  summary: { titleKey?: string; title?: string; shown: number; total: number }
  showAll?: { titleKey: string; value: string | null }
}

/** Core's `FilterGroup`. A `kind` this build does not know is left out, never drawn as a dropdown. */
export type FilterGroup = { field: string; titleKey: string } & (
  | { kind: "single"; picks: FilterPick[] }
  | { kind: "multi"; multi: FilterToggles }
)

export type SortAndFilterSurface = "list" | "project" | "myTasks"

/** Core's id for My Tasks: a list's sheet without Assignee (ADEV-1556). */
const MY_TASKS_ID = "virtual:my-tasks"

export interface SortAndFilterInput {
  surface: SortAndFilterSurface
  values: SortAndFilterValues
  /** The lists "in lists" names. */
  namedLists: ReadonlyArray<{ id: string; name: string }>
  projectId?: string | null
  /** The project's own columns (`Project.customStates`). */
  customStates: unknown
  policyStated: boolean
}

export const ALSO_IN_KEY = "filter.lists.also_in"
export const ALSO_IN_UNAVAILABLE_KEY = "filter.lists.also_in_unavailable"
export const STATES_ALL_KEY = "filter.states.all"
export const STATES_SHOWN_KEY = "filter.states.shown"
export const STATES_SHOW_ALL_KEY = "filter.states.show_all"

const isDrawable = (group: FilterGroup) =>
  (group.kind === "single" && Array.isArray(group.picks)) || (group.kind === "multi" && Boolean(group.multi))

/** Core's groups, or null while it cannot answer. */
export function coreGroups({ surface, values, namedLists, projectId, customStates, policyStated }: SortAndFilterInput): FilterGroup[] | null {
  const shared = { lists: namedLists, customStates: customStates ?? null }
  const saved = { ...values, filterHiddenStatuses: readableHiddenStatuses(values.filterHiddenStatuses) }
  const answer = askViewCore(
    surface === "project"
      ? {
          kind: "projectViewFilterOptions",
          ...shared,
          projectId: projectId ?? "",
          savedListIds: namedLists.map(list => list.id),
          view: { id: "project-view", name: "", ...saved },
          wide: true,
        }
      : { kind: "listFilterOptions", ...shared, list: { id: surface === "myTasks" ? MY_TASKS_ID : "list-view", name: "", ...saved }, policyStated },
  ) as { groups?: FilterGroup[] } | null
  return Array.isArray(answer?.groups) ? answer.groups.filter(isDrawable) : null
}

function statesGroup(saved: string, customStates: unknown): FilterGroup {
  const hidden = parseHiddenStatuses(saved)
  // `boardColumnsFor`, whose ids are the filter's; the board's own ids match no task.
  const toggles = boardColumnsFor({ customStates }).map(column => ({
    id: column.id,
    title: column.name,
    isShown: !hidden.includes(column.id),
    value: formatHiddenStatuses(toggleHiddenStatus(hidden, column.id)),
  }))
  const shown = toggles.filter(toggle => toggle.isShown)
  const counts = { shown: shown.length, total: toggles.length }
  return {
    field: "filterHiddenStatuses",
    titleKey: "filter.states.title",
    kind: "multi",
    multi: {
      toggles,
      summary:
        hidden.length === 0
          ? { titleKey: STATES_ALL_KEY, ...counts }
          : shown.length === 1
            ? { title: shown[0].title, ...counts }
            : { titleKey: STATES_SHOWN_KEY, ...counts },
      ...(hidden.length > 0 ? { showAll: { titleKey: STATES_SHOW_ALL_KEY, value: null } } : {}),
    },
  }
}

/** My Tasks' "Assigned to me by others", under the date filter it gets past. In core's words. */
function includeAssignedGroup(saved = "none"): FilterGroup {
  return {
    field: "includeAssigned",
    titleKey: "filter.include_assigned.title",
    kind: "single",
    picks: MY_TASKS_INCLUDE_ASSIGNED_VALUES.map(value => ({
      value,
      titleKey: `filter.include_assigned.${value}`,
      isSelected: value === saved,
    })),
  }
}

/** The rows before core has loaded, in core's order so nothing moves when it does. */
export function fallbackGroups({ surface, values, namedLists, customStates, policyStated }: SortAndFilterInput): FilterGroup[] {
  // The words of these are web's own, found by field and value, so they carry no core key.
  const single = (field: keyof SortAndFilterValues, options: readonly FilterOption[], more: Omit<FilterPick, "isSelected">[] = []): FilterGroup => ({
    field,
    titleKey: "",
    kind: "single",
    picks: [...options.map(({ value }) => ({ value, titleKey: "" })), ...more].map(pick => ({
      ...pick,
      isSelected: pick.value === values[field],
    })),
  })
  const alsoIn: Omit<FilterPick, "isSelected">[] = [...namedLists]
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id))
    .map(list => ({ value: inListsFilterFor(list.id), titleKey: ALSO_IN_KEY, title: list.name }))
  // A saved list that is no longer offered stays selectable, so the row never reads blank.
  if (inListsFilterListId(values.filterInLists) && !alsoIn.some(pick => pick.value === values.filterInLists)) {
    alsoIn.push({ value: values.filterInLists, titleKey: ALSO_IN_UNAVAILABLE_KEY })
  }
  const sorts = surface === "project" ? PROJECT_SORT_BY_OPTIONS : SORT_BY_OPTIONS
  return [
    single("filterCompletion", COMPLETION_FILTER_OPTIONS),
    ...(surface === "myTasks" ? [] : [single("filterAssignee", ASSIGNEE_FILTER_OPTIONS)]),
    single("filterDueDate", DUE_DATE_FILTER_OPTIONS),
    ...(surface === "myTasks" ? [includeAssignedGroup(values.includeAssigned)] : []),
    single("filterPriority", PRIORITY_FILTER_OPTIONS),
    single("filterAssignedBy", ASSIGNED_BY_FILTER_OPTIONS),
    statesGroup(values.filterHiddenStatuses, customStates),
    single("filterRepeating", REPEATING_FILTER_OPTIONS),
    single("filterInLists", IN_LISTS_FILTER_OPTIONS, alsoIn),
    single("sortBy", visibleOptions(sorts, policyStated || values.sortBy === "policy")),
  ]
}

export function sortAndFilterGroups(input: SortAndFilterInput): FilterGroup[] {
  return coreGroups(input) ?? fallbackGroups(input)
}
