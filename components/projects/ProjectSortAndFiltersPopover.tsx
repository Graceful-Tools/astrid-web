"use client"

/**
 * A project's Sort & Filters (ADEV-832, ADEV-1442): the list's sheet, opened by the list's funnel,
 * with the list's own rows (`SortAndFilterRows`), every filter included. Jon, on ADEV-822: "remove
 * as much of the custom project ui as possible and reuse list ui".
 *
 * Two things are the project's (docs/specs/PROJECT_VIEW.md): **List** is a sort, first (rule 5), and
 * "in lists" names only the project's lists (rule 4). Every pick is the person's own view of the
 * project, saved with it (`saveView`, ProjectBoardView), not on any list. Board state and GitHub
 * field filters are a list's: a project view has nowhere to save them.
 */

import React from "react"
import { FilterCircleIcon } from "@/components/ui/header-icons"
import { SettingsModalShell } from "@/components/list-settings/SettingsModalShell"
import { SortAndFilterRows, type SortAndFilterValues } from "@/components/list-settings/SortAndFilterRows"
import { coreDueDateWindow } from "@/lib/date-filter-utils"
import { getAllListMembers } from "@/lib/list-member-utils"
import {
  NO_SAVED_VIEW,
  PROJECT_VIEW_FILTER_KEYS,
  PROJECT_VIEW_NO_FILTER,
  projectViewIsFiltered,
  type ProjectViewSaved,
} from "@/lib/project-view"
import { useTranslations } from "@/lib/i18n/client"
import type { TaskList, User } from "@/types/task"

export interface ProjectSortAndFiltersPopoverProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The person's saved view, with the sort in force. */
  view: ProjectViewSaved & { sortBy: string }
  /** Saves the changed fields; null is "no filter". */
  onChange: (patch: Partial<ProjectViewSaved>) => void
  /** The project's lists, in the project's order: the only ones "in lists" offers. */
  projectLists: readonly TaskList[]
  currentUser?: User | null
}

export function ProjectSortAndFiltersPopover({
  open,
  onOpenChange,
  view,
  onChange,
  projectLists,
  currentUser,
}: ProjectSortAndFiltersPopoverProps) {
  const { t } = useTranslations()

  const values = { sortBy: view.sortBy } as SortAndFilterValues
  for (const key of PROJECT_VIEW_FILTER_KEYS) values[key] = view[key] || PROJECT_VIEW_NO_FILTER[key]
  values.filterDueDate = coreDueDateWindow(values.filterDueDate)

  // Everyone on any of the project's lists, once.
  const members = React.useMemo(
    () => [...new Map(projectLists.flatMap(list => getAllListMembers(list)).map(({ id, name, email, image }) => [id, { id, name, email, image } as User])).values()],
    [projectLists],
  )

  const save = (patch: Partial<SortAndFilterValues>) => {
    const saved: Partial<ProjectViewSaved> = { ...patch }
    for (const key of PROJECT_VIEW_FILTER_KEYS) {
      if (saved[key] === PROJECT_VIEW_NO_FILTER[key]) saved[key] = null
    }
    onChange(saved)
  }

  const clear = () => {
    const cleared: Partial<ProjectViewSaved> = { sortBy: NO_SAVED_VIEW.sortBy }
    for (const key of PROJECT_VIEW_FILTER_KEYS) cleared[key] = null
    onChange(cleared)
  }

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
      <div className="p-4 pb-8 md:pb-4 space-y-4">
        <SortAndFilterRows
          surface="project"
          values={values}
          onChange={save}
          currentUser={currentUser}
          members={members}
          namedLists={projectLists}
          onClear={projectViewIsFiltered(view) ? clear : undefined}
        />
      </div>
    </SettingsModalShell>
  )
}
