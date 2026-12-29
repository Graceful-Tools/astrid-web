"use client"

/**
 * The user-list Sort & Filters panel.
 *
 * Laid out by how often each control is used (AWTD-1271): Sort first, then
 * which tasks show (complete/incomplete — the filter most people want), then
 * the rest of the filters, and the list options (favourite, saved filter,
 * show subtasks) last. Every filter is the same kind of control at the same
 * width, so the column of dropdowns lines up; Assignee and Assigned-by used to
 * be text links that only turned into dropdowns once tapped.
 *
 * The rows themselves are `SortAndFilterRows`, which a project's panel draws too (ADEV-1442).
 */

import React, { useContext, useState, useEffect } from "react"
import { ListDefaultViewContext } from "@/hooks/list-default-view-context"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { SortAndFilterRows, type SortAndFilterValues } from "./list-settings/SortAndFilterRows"
import { useListTradeoffPolicyStated } from "@/hooks/use-list-tradeoff-policy"
import { Checkbox } from "@/components/ui/checkbox"
import type { TaskList, User } from "../types/task"
import { getAllListMembers } from "@/lib/list-member-utils"
import { Star, StarOff } from "lucide-react"
import { Switch } from "@/components/ui/switch"
import { useTranslations } from "@/lib/i18n/client"
import { DEFAULT_LIST_SHOW_SUBTASKS } from "@/lib/list-subtask-visibility"
import { apiPatch } from '@/lib/api'
import { ProjectFieldFilterSelect } from "./list-settings/ProjectFieldFilterSelect"
import { StatusFilterSelect } from "./list-settings/StatusFilterSelect"
import { coreDueDateWindow } from "@/lib/date-filter-utils"
import { coreSortBy } from "@/lib/task-sort"
import { canUserSetListDefaultView } from "@/lib/list-permissions"
import { followsListDefaultView } from "@/lib/list-default-view"

interface ListSortAndFiltersProps {
  list: TaskList
  currentUser: User
  onUpdate: (list: TaskList) => void
  onFavoriteToggle?: (listId: string) => void
  /**
   * Gates the per-list "Show subtasks" toggle. The rest of this panel is
   * per-member filter state, but showSubtasks is a list-level setting the
   * API only accepts from an owner/admin — showing it to everyone would
   * offer a control whose save is rejected. (Task dce843a1)
   */
  canEditSettings?: boolean
  /** The lists "in lists" can name, regular or label (ADEV-701). Without them only the any/none values show. */
  lists?: TaskList[]
}

/** The list's saved view as the rows show it. A retired window or order shows as the one it now means (AWTD-1583). */
function valuesOf(list: TaskList): SortAndFilterValues {
  return {
    sortBy: coreSortBy(list.sortBy || "auto"),
    filterCompletion: list.filterCompletion || "all",
    filterPriority: list.filterPriority || "all",
    filterDueDate: coreDueDateWindow(list.filterDueDate || "all"),
    filterAssignee: list.filterAssignee || "all",
    filterAssignedBy: list.filterAssignedBy || "all",
    filterRepeating: list.filterRepeating || "all",
    filterInLists: list.filterInLists || "dont_filter",
  }
}

const CLEARED: SortAndFilterValues = {
  sortBy: "auto",
  filterCompletion: "default",
  filterPriority: "all",
  filterDueDate: "all",
  filterAssignee: "all",
  filterAssignedBy: "all",
  filterRepeating: "all",
  filterInLists: "dont_filter",
}

export function ListSortAndFilters({
  list,
  currentUser,
  onUpdate,
  onFavoriteToggle,
  canEditSettings = false,
  lists = []
}: ListSortAndFiltersProps) {
  const { t } = useTranslations()
  // Make my current view the list's default for everyone ('set'), or return me to the list's
  // default ('return'). Absent outside the task manager, where the panel behaves as it did before
  // a list had a default (ADEV-697).
  const onDefaultView = useContext(ListDefaultViewContext)

  // The saved view, shown at once when a row changes and re-read when the list does.
  const [values, setValues] = useState<SortAndFilterValues>(() => valuesOf(list))
  const [isVirtual, setIsVirtual] = useState<boolean>(list.isVirtual || false)
  const [isToggleFavorite, setIsToggleFavorite] = useState(false)
  // The Policy sort is offered only where a trade-off policy is stated (ADEV-281). Until that is
  // known it is not offered, and a saved `policy` on a list with none reads as Auto.
  const policyStated = useListTradeoffPolicyStated(list.id)

  useEffect(() => {
    setValues(valuesOf(list))
    setIsVirtual(list.isVirtual || false)
  }, [
    list.id,
    list.filterCompletion,
    list.filterDueDate,
    list.filterAssignee,
    list.filterAssignedBy,
    list.filterRepeating,
    list.filterPriority,
    list.filterInLists,
    list.isVirtual,
    list.sortBy
  ])

  // Get all users who can be assigned to tasks (anyone who has access to this list)
  const getDefaultAssigneeOptions = () => {
    const allMembers = getAllListMembers(list)

    // Convert ListMemberDefinition to User format for the dropdown
    // The member rows read only these four.
    return allMembers.map(({ id, name, email, image }) => ({ id, name, email, image } as User))
  }

  const handleToggleFavorite = async () => {
    if (onFavoriteToggle) {
      // Use dedicated handler that calls PATCH endpoint (works for all members)
      onFavoriteToggle(list.id)
      return
    }
    setIsToggleFavorite(true)
    try {
      // apiPatch, not fetch. This route is PATCH-only because it is the one
      // favourite path open to a non-owner member, and lib/api had no PATCH
      // helper until task b8b21855 — which is the whole reason this call was
      // still raw and still lost offline. A non-ok response now throws.
      await apiPatch(`/api/v1/lists/${list.id}/favorite`, { isFavorite: !list.isFavorite })

      // Update the list with the new favorite status
      onUpdate({
        ...list,
        isFavorite: !list.isFavorite,
        favoriteOrder: !list.isFavorite ? 1 : null
      })
    } catch (error) {
      console.error('Error toggling favorite:', error)
    } finally {
      setIsToggleFavorite(false)
    }
  }

  // The one new control: owners and admins (core decides) copy their view to the list. Not offered
  // to someone who is already looking at the default, since there is nothing of theirs to copy.
  const followsDefault = followsListDefaultView(list)
  const canMakeDefault =
    !!onDefaultView && canUserSetListDefaultView(currentUser, list) && !followsDefault
  // On a list that reports it, clearing goes back to the list's default, which is "no filters"
  // only when nobody has set one. Someone already on the default has nothing to clear.
  const clearsToDefault = !!onDefaultView && list.followsDefaultView !== undefined

  const clearAllFilters = () => {
    if (clearsToDefault) {
      void onDefaultView?.(list.id, 'return')
      return
    }
    setValues(CLEARED)
    onUpdate({ ...list, ...CLEARED, filterProjectField: null, filterHiddenStatuses: null } as TaskList)
  }

  const hasActiveFilters =
    (Object.keys(CLEARED) as (keyof SortAndFilterValues)[]).some(key => key !== "sortBy" && values[key] !== CLEARED[key]) ||
    Boolean(list.filterProjectField) ||
    Boolean(list.filterHiddenStatuses)

  // Every other list this person can see, regular or label (a label is a flavour of list).
  const namedLists = lists.filter(other => other.id !== list.id && !other.virtualListType && other.listType !== "status")

  return (
    <div className="space-y-4">
      <SortAndFilterRows
        surface="list"
        values={values}
        onChange={patch => {
          setValues(current => ({ ...current, ...patch }))
          onUpdate({ ...list, ...patch } as TaskList)
        }}
        currentUser={currentUser}
        members={getDefaultAssigneeOptions()}
        namedLists={namedLists}
        policyStated={policyStated}
        listOnlyFilters={
          <>
            {/* Hide one or more board states, custom ones included (ADEV-397) */}
            <StatusFilterSelect
              list={list}
              onChange={(value) => onUpdate({ ...list, filterHiddenStatuses: value })}
            />
            {/* Filter by a GitHub project field — only renders on a GitHub board (AWTD-1259) */}
            <ProjectFieldFilterSelect
              list={list}
              onChange={(value) => onUpdate({ ...list, filterProjectField: value })}
            />
          </>
        }
        onClear={(clearsToDefault ? !followsDefault : hasActiveFilters) ? clearAllFilters : undefined}
      >
        {canMakeDefault && (
          <div className="flex items-center justify-between gap-3" data-testid="make-default-view-row">
            <span className="text-xs theme-text-muted">{t('listSettings.makeDefaultForEveryoneHint')}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void onDefaultView?.(list.id, 'set')}
              data-testid="make-default-view-button"
              className="shrink-0 text-xs"
            >
              {t('listSettings.makeDefaultForEveryone')}
            </Button>
          </div>
        )}
      </SortAndFilterRows>

      {/* List options — set once, so they sit below the filters people reach for. */}
      <div className="border-t theme-border pt-4 space-y-3" data-testid="list-options-section">
        <Label className="text-xs font-medium uppercase tracking-wide theme-text-muted">
          {t("listSettings.listOptions")}
        </Label>

        <div className="flex items-center justify-between" data-testid="favorite-row">
          <Label className="text-sm theme-text-secondary">{t('listSettings.filters.favorite')}</Label>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleToggleFavorite}
            disabled={isToggleFavorite}
            className="flex items-center space-x-2 hover:theme-bg-hover"
          >
            {list.isFavorite ? (
              <>
                <Star className="w-4 h-4 text-category-amber fill-current" />
                <span className="text-category-amber">{t('listSettings.filters.removeFromFavorites')}</span>
              </>
            ) : (
              <>
                <StarOff className="w-4 h-4 theme-text-muted" />
                <span className="theme-text-muted">{t('listSettings.filters.makeFavorite')}</span>
              </>
            )}
          </Button>
        </div>

        <div className="flex items-center justify-between" data-testid="saved-filter-row">
          <div className="flex flex-col">
            <Label className="text-sm theme-text-secondary">{t('listSettings.filters.savedFilter')}</Label>
            <span className="text-xs theme-text-muted">{t('listSettings.filters.savedFilterDescription')}</span>
          </div>
          <Checkbox
            checked={isVirtual}
            onCheckedChange={(checked) => {
              const virtualValue = checked === true
              setIsVirtual(virtualValue)
              onUpdate({ ...list, isVirtual: virtualValue })
            }}
            className="theme-checkbox"
          />
        </div>

        {/* Show subtasks — per-list, owner/admin only. Lives here rather than in
            Admin Settings because it decides what the list VIEW renders, which is
            what everything else on this panel does. */}
        {canEditSettings && (
          <div className="flex items-center justify-between" data-testid="show-subtasks-row">
            <div className="flex flex-col pr-3">
              <Label className="text-sm theme-text-secondary">{t("lists.showSubtasksLabel")}</Label>
              <span className="text-xs theme-text-muted">{t("lists.showSubtasksDescription")}</span>
            </div>
            <Switch
              checked={list.showSubtasks ?? DEFAULT_LIST_SHOW_SUBTASKS}
              onCheckedChange={(value) => onUpdate({ ...list, showSubtasks: value })}
              aria-label={t("lists.showSubtasksLabel")}
              data-testid="show-subtasks-toggle"
              className="shrink-0"
            />
          </div>
        )}
      </div>
    </div>
  )
}
