"use client"

/**
 * A project's Sort & Filters (ADEV-832): the list's sheet, opened by the list's funnel, in place
 * of the project header's own sort and "All lists" dropdowns. Jon, on ADEV-822: "remove as much of
 * the custom project ui as possible and reuse list ui".
 *
 * The same shell and rows as a list's (`ListSortAndFiltersPopover`, `FilterRow`), with the two
 * differences docs/specs/PROJECT_VIEW.md gives a project:
 * - **List** is a sort here and nowhere else, and comes first (rule 5);
 * - "in lists" names only the project's lists (rule 4).
 *
 * Both are the person's own view of the project, saved with it (`saveView`, ProjectBoardView), not
 * on any list. The other filters come from the view's Sort & Filters as before (ADEV-156).
 */

import { FilterCircleIcon } from "@/components/ui/header-icons"
import React from "react"
import { SelectItem } from "@/components/ui/select"
import { SettingsModalShell } from "@/components/list-settings/SettingsModalShell"
import { FilterRow, FilterSelectItems, SORT_BY_OPTIONS, visibleOptions } from "@/components/list-settings/filter-options"
import { inListsFilterFor } from "@/lib/in-lists-filter"
import { PROJECT_LIST_SORT } from "@/lib/project-view"
import { useTranslations } from "@/lib/i18n/client"

/** The "in lists" value for no filter, as on a list. */
export const PROJECT_NO_LIST_FILTER = "dont_filter"

export interface ProjectSortAndFiltersPopoverProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  sortBy: string
  onSortByChange: (sortBy: string) => void
  /** `list:<id>`, or null for every list. */
  filterInLists: string | null
  onFilterInListsChange: (value: string | null) => void
  /** The project's lists, in the project's order: the only ones "in lists" offers. */
  projectLists: ReadonlyArray<{ id: string; name: string }>
}

export function ProjectSortAndFiltersPopover({
  open,
  onOpenChange,
  sortBy,
  onSortByChange,
  filterInLists,
  onFilterInListsChange,
  projectLists,
}: ProjectSortAndFiltersPopoverProps) {
  const { t } = useTranslations()
  return (
    <SettingsModalShell
      open={open}
      onOpenChange={onOpenChange}
      header={
        <>
          <FilterCircleIcon className="w-4 h-4 theme-text-muted" />
          <h2 className="text-lg font-semibold theme-text-primary">{t("listSettings.sortAndFilters")}</h2>
        </>
      }
      subtitle={t("listSettings.sortAndFiltersAreYours")}
      variant="sheet"
    >
      <div className="p-4 pb-8 md:pb-4 space-y-3">
        <FilterRow label={t("listSettings.sortBy")} value={sortBy} onChange={onSortByChange} testId="project-sort-by-row">
          <SelectItem value={PROJECT_LIST_SORT}>{t("lists.list")}</SelectItem>
          {/* A project states no trade-off policy of its own, so the policy order is not offered. */}
          <FilterSelectItems options={visibleOptions(SORT_BY_OPTIONS, false)} />
        </FilterRow>
        <FilterRow
          label={t("listSettings.filters.listFilter")}
          value={filterInLists ?? PROJECT_NO_LIST_FILTER}
          onChange={value => onFilterInListsChange(value === PROJECT_NO_LIST_FILTER ? null : value)}
          testId="project-in-lists-row"
        >
          <SelectItem value={PROJECT_NO_LIST_FILTER}>{t("projectMode.filterAllLists")}</SelectItem>
          {projectLists.map(list => (
            <SelectItem key={list.id} value={inListsFilterFor(list.id)}>{list.name}</SelectItem>
          ))}
        </FilterRow>
      </div>
    </SettingsModalShell>
  )
}
