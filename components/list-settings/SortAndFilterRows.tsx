"use client"

/**
 * The sort and filter rows of Sort & Filters, for a list and for a project (ADEV-1442): one set of
 * rows, so a filter cannot be on one and missing from the other. The caller holds the values and
 * saves each change: on the list (`ListSortAndFilters`) or with the person's project view
 * (`ProjectSortAndFiltersPopover`).
 *
 * `surface` is the only difference. A project also sorts by List, first
 * (docs/specs/PROJECT_VIEW.md rule 5), and its rows' test ids start with `project-`.
 */
import React from "react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { SelectItem } from "@/components/ui/select"
import {
  COMPLETION_FILTER_OPTIONS,
  DUE_DATE_FILTER_OPTIONS,
  FilterRow,
  FilterSelectItems,
  PRIORITY_FILTER_OPTIONS,
  SORT_BY_OPTIONS,
  visibleOptions,
} from "@/components/list-settings/filter-options"
import { StatusFilterSelect } from "@/components/list-settings/StatusFilterSelect"
import { inListsFilterFor, inListsFilterListId } from "@/lib/in-lists-filter"
import { PROJECT_LIST_SORT } from "@/lib/project-view"
import { useTranslations } from "@/lib/i18n/client"
import type { ViewFilterValues } from "@/lib/view-filters"
import type { User } from "@/types/task"

/** Every value the rows show, under the names a list and a project view both save them. */
export interface SortAndFilterValues extends ViewFilterValues {
  sortBy: string
}

/** [value, colour class, i18n key] of each option in the Repeating filter. */
const REPEATING_FILTER_ITEMS = [
  ["all", "text-category-blue", "listSettings.show.allTasks"],
  ["not_repeating", "text-theme-muted", "listSettings.filters.notRepeating"],
  ["daily", "text-category-green", "repeating.daily"],
  ["weekly", "text-category-blue", "repeating.weekly"],
  ["monthly", "text-category-purple", "repeating.monthly"],
  ["yearly", "text-category-orange", "repeating.yearly"],
  ["custom", "text-category-pink", "repeating.custom"],
] as const

type FilterMember = Pick<User, "id" | "name" | "email" | "image">

function MemberItem({ member }: { member: FilterMember }) {
  return (
    <SelectItem value={member.id}>
      <div className="flex items-center space-x-2 min-w-0">
        <Avatar className="w-4 h-4 shrink-0">
          <AvatarImage src={member.image || "/placeholder.svg"} />
          <AvatarFallback className="text-xs">
            {member.name?.charAt(0) || member.email.charAt(0)}
          </AvatarFallback>
        </Avatar>
        <span className="truncate">{member.name || member.email}</span>
      </div>
    </SelectItem>
  )
}

export interface SortAndFilterRowsProps {
  surface: "list" | "project"
  values: SortAndFilterValues
  onChange: (patch: Partial<SortAndFilterValues>) => void
  currentUser?: Pick<User, "name" | "email"> | null
  /** The people Assignee and Assigned by name. */
  members: readonly FilterMember[]
  /** The lists "in lists" names. */
  namedLists: ReadonlyArray<{ id: string; name: string }>
  /** The Policy sort is offered only where a trade-off policy is stated (ADEV-281). */
  policyStated?: boolean
  /** The project whose board states Board state offers. */
  projectId?: string | null
  /** The GitHub field filter, which only a list saves (lib/view-filters.ts), drawn after Board state. */
  listOnlyFilters?: React.ReactNode
  /** Draws Clear all when there is something to clear. */
  onClear?: () => void
  /** Drawn under the filters. */
  children?: React.ReactNode
}

export function SortAndFilterRows({
  surface,
  values,
  onChange,
  currentUser,
  members,
  namedLists,
  policyStated = false,
  projectId,
  listOnlyFilters,
  onClear,
  children,
}: SortAndFilterRowsProps) {
  const { t } = useTranslations()
  const row = (field: keyof SortAndFilterValues, testId: string) => ({
    value: values[field],
    onChange: (value: string) => onChange({ [field]: value }),
    testId: surface === "project" ? `project-${testId}` : testId,
  })
  const currentUserLabel = t("listSettings.filters.me", { name: currentUser?.name || currentUser?.email || "" })

  // A value naming a list that is no longer offered stays selectable, so the row never reads blank.
  const pickedListId = inListsFilterListId(values.filterInLists)
  const offeredLists = pickedListId && !namedLists.some(list => list.id === pickedListId)
    ? [...namedLists, { id: pickedListId, name: pickedListId }]
    : namedLists

  return (
    <>
      {/* Most used first: how the tasks are ordered, and whether completed tasks show. */}
      <div className="space-y-3">
        <FilterRow
          label={t("listSettings.sortBy")}
          {...row("sortBy", "sort-by-row")}
          value={values.sortBy === "policy" && !policyStated ? "auto" : values.sortBy}
        >
          {surface === "project" && <SelectItem value={PROJECT_LIST_SORT}>{t("lists.list")}</SelectItem>}
          <FilterSelectItems options={visibleOptions(SORT_BY_OPTIONS, policyStated)} />
        </FilterRow>
        <FilterRow label={t("listSettings.showTasks")} {...row("filterCompletion", "show-tasks-row")}>
          <FilterSelectItems options={COMPLETION_FILTER_OPTIONS} />
        </FilterRow>
      </div>

      {/* The rest of the filters */}
      <div className="border-t theme-border pt-4 space-y-3">
        <FilterRow label={t("listSettings.priorityFilter")} {...row("filterPriority", "priority-filter-row")}>
          <FilterSelectItems options={PRIORITY_FILTER_OPTIONS} />
        </FilterRow>
        <FilterRow label={t("listSettings.dueDateFilter")} {...row("filterDueDate", "due-date-filter-row")}>
          <FilterSelectItems options={DUE_DATE_FILTER_OPTIONS} />
        </FilterRow>
        <FilterRow label={t("listSettings.assigneeFilter")} {...row("filterAssignee", "assignee-filter-row")}>
          <SelectItem value="all">{t("listSettings.filters.allAssignees")}</SelectItem>
          <SelectItem value="current_user">{currentUserLabel}</SelectItem>
          <SelectItem value="not_current_user">{t("listSettings.filters.notMe")}</SelectItem>
          <SelectItem value="unassigned">{t("tasks.unassigned")}</SelectItem>
          {members.map(member => <MemberItem key={member.id} member={member} />)}
        </FilterRow>
        <FilterRow label={t("listSettings.filters.assignedByFilter")} {...row("filterAssignedBy", "assigned-by-filter-row")}>
          <SelectItem value="all">{t("listSettings.filters.allCreators")}</SelectItem>
          <SelectItem value="current_user">{currentUserLabel}</SelectItem>
          <SelectItem value="not_current_user">{t("listSettings.filters.notMe")}</SelectItem>
          {members.map(member => <MemberItem key={member.id} member={member} />)}
        </FilterRow>

        {/* Hide one or more board states, custom ones included (ADEV-397, ADEV-1443) */}
        <StatusFilterSelect
          projectId={projectId}
          {...row("filterHiddenStatuses", "status-filter-row")}
          onChange={value => onChange({ filterHiddenStatuses: value ?? "" })}
        />
        {listOnlyFilters}

        <FilterRow label={t("listSettings.filters.repeatingFilter")} {...row("filterRepeating", "repeating-filter-row")}>
          {REPEATING_FILTER_ITEMS.map(([value, color, key]) => (
            <SelectItem key={value} value={value}><span className={color}>{t(key)}</span></SelectItem>
          ))}
        </FilterRow>
        <FilterRow label={t("listSettings.filters.listFilter")} {...row("filterInLists", "in-lists-row")}>
          <SelectItem value="dont_filter"><span className="text-category-blue">{t("listSettings.show.allTasks")}</span></SelectItem>
          <SelectItem value="in_list"><span className="text-category-green">{t("listSettings.filters.inAnyList")}</span></SelectItem>
          <SelectItem value="not_in_list"><span className="text-category-orange">{t("listSettings.filters.notInAnyList")}</span></SelectItem>
          {offeredLists.map(list => (
            <SelectItem key={list.id} value={inListsFilterFor(list.id)}>
              <span className="text-category-purple">{t("listSettings.filters.alsoInList", { name: list.name })}</span>
            </SelectItem>
          ))}
        </FilterRow>

        {onClear && (
          <div className="flex justify-end">
            <Button
              variant="ghost"
              size="sm"
              onClick={onClear}
              className="text-xs text-brand hover:text-brand-hover"
            >
              {t("common.clearAll")}
            </Button>
          </div>
        )}

        {children}
      </div>
    </>
  )
}
