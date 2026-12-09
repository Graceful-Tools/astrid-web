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
 */

import React, { useContext, useState, useEffect } from "react"
import { ListDefaultViewContext } from "@/hooks/list-default-view-context"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  COMPLETION_FILTER_OPTIONS,
  DUE_DATE_FILTER_OPTIONS,
  FILTER_TRIGGER_CLASS,
  FilterSelectItems,
  PRIORITY_FILTER_OPTIONS,
  SORT_BY_OPTIONS,
  visibleOptions,
} from "./list-settings/filter-options"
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
import { inListsFilterFor, inListsFilterListId } from "@/lib/in-lists-filter"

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

/** A label on the left, its dropdown on the right — the one row shape every filter uses. */
function FilterRow({
  label,
  value,
  onChange,
  testId,
  children,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  testId?: string
  children: React.ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-3" data-testid={testId}>
      <Label className="text-sm theme-text-secondary">{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className={FILTER_TRIGGER_CLASS} aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="z-above-modal">{children}</SelectContent>
      </Select>
    </div>
  )
}

function MemberItem({ member }: { member: User }) {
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

  // Filter states loaded from list settings
  const [filterPriority, setFilterPriority] = useState<string>(list.filterPriority || "all")
  const [filterAssignee, setFilterAssignee] = useState<string>(list.filterAssignee || "all")
  const [filterDueDate, setFilterDueDate] = useState<string>(coreDueDateWindow(list.filterDueDate || "all"))
  const [filterCompletion, setFilterCompletion] = useState<string>(list.filterCompletion || "all")
  const [filterAssignedBy, setFilterAssignedBy] = useState<string>(list.filterAssignedBy || "all")
  const [filterRepeating, setFilterRepeating] = useState<string>(list.filterRepeating || "all")
  const [filterInLists, setFilterInLists] = useState<string>(list.filterInLists || "dont_filter")
  const [isVirtual, setIsVirtual] = useState<boolean>(list.isVirtual || false)
  const [sortBy, setSortBy] = useState<string>(coreSortBy(list.sortBy || "auto"))
  const [isToggleFavorite, setIsToggleFavorite] = useState(false)
  // The Policy sort is offered only where a trade-off policy is stated (ADEV-281). Until that is
  // known it is not offered, and a saved `policy` on a list with none reads as Auto.
  const policyStated = useListTradeoffPolicyStated(list.id)

  // Update filter states when list changes
  useEffect(() => {
    setFilterCompletion(list.filterCompletion || "all")
    // A retired window or order shows as the one it now means (AWTD-1583).
    setFilterDueDate(coreDueDateWindow(list.filterDueDate || "all"))
    setFilterAssignee(list.filterAssignee || "all")
    setFilterAssignedBy(list.filterAssignedBy || "all")
    setFilterRepeating(list.filterRepeating || "all")
    setFilterPriority(list.filterPriority || "all")
    setFilterInLists(list.filterInLists || "dont_filter")
    setIsVirtual(list.isVirtual || false)
    setSortBy(coreSortBy(list.sortBy || "auto"))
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
    // MemberItem reads only these four.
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
    const resetFilters = {
      filterCompletion: "default",
      filterDueDate: "all",
      filterAssignee: "all",
      filterAssignedBy: "all",
      filterRepeating: "all",
      filterPriority: "all",
      filterInLists: "dont_filter",
      filterProjectField: null,
      filterHiddenStatuses: null,
      sortBy: "auto"
    }

    setFilterCompletion("default")
    setFilterDueDate("all")
    setFilterAssignee("all")
    setFilterAssignedBy("all")
    setFilterRepeating("all")
    setFilterPriority("all")
    setFilterInLists("dont_filter")
    setSortBy("auto")

    onUpdate({ ...list, ...resetFilters })
  }

  const hasActiveFilters = (
    filterCompletion !== "default" ||
    filterDueDate !== "all" ||
    filterAssignee !== "all" ||
    filterAssignedBy !== "all" ||
    filterRepeating !== "all" ||
    filterPriority !== "all" ||
    filterInLists !== "dont_filter" ||
    Boolean(list.filterProjectField) ||
    Boolean(list.filterHiddenStatuses)
  )

  // Every other list this person can see, regular or label (a label is a flavour of list). A value
  // naming a list that is no longer visible stays selectable so the row never reads blank.
  const namedLists = lists.filter(other => other.id !== list.id && !other.virtualListType && other.listType !== "status")
  const pickedListId = inListsFilterListId(filterInLists)
  if (pickedListId && !namedLists.some(other => other.id === pickedListId)) {
    namedLists.push({ id: pickedListId, name: pickedListId } as TaskList)
  }

  const members = getDefaultAssigneeOptions()
  const currentUserLabel = t('listSettings.filters.me', { name: currentUser.name || currentUser.email })

  return (
    <div className="space-y-4">
      {/* Most used first: how the list is ordered, and whether completed tasks show. */}
      <div className="space-y-3">
        <FilterRow
          label={t("listSettings.sortBy")}
          value={sortBy === "policy" && !policyStated ? "auto" : sortBy}
          onChange={(value) => {
            setSortBy(value)
            onUpdate({ ...list, sortBy: value })
          }}
          testId="sort-by-row"
        >
          <FilterSelectItems options={visibleOptions(SORT_BY_OPTIONS, policyStated)} />
        </FilterRow>

        <FilterRow
          label={t("listSettings.showTasks")}
          value={filterCompletion}
          onChange={(value) => {
            setFilterCompletion(value)
            onUpdate({ ...list, filterCompletion: value })
          }}
          testId="show-tasks-row"
        >
          <FilterSelectItems options={COMPLETION_FILTER_OPTIONS} />
        </FilterRow>
      </div>

      {/* The rest of the filters */}
      <div className="border-t theme-border pt-4 space-y-3">
        <FilterRow
          label={t("listSettings.priorityFilter")}
          value={filterPriority}
          onChange={(value) => {
            setFilterPriority(value)
            onUpdate({ ...list, filterPriority: value })
          }}
          testId="priority-filter-row"
        >
          <FilterSelectItems options={PRIORITY_FILTER_OPTIONS} />
        </FilterRow>

        <FilterRow
          label={t("listSettings.dueDateFilter")}
          value={filterDueDate}
          onChange={(value) => {
            setFilterDueDate(value)
            onUpdate({ ...list, filterDueDate: value })
          }}
        >
          <FilterSelectItems options={DUE_DATE_FILTER_OPTIONS} />
        </FilterRow>

        <FilterRow
          label={t("listSettings.assigneeFilter")}
          value={filterAssignee}
          onChange={(value) => {
            setFilterAssignee(value)
            onUpdate({ ...list, filterAssignee: value })
          }}
        >
          <SelectItem value="all">{t('listSettings.filters.allAssignees')}</SelectItem>
          <SelectItem value="current_user">{currentUserLabel}</SelectItem>
          <SelectItem value="not_current_user">{t('listSettings.filters.notMe')}</SelectItem>
          <SelectItem value="unassigned">{t('tasks.unassigned')}</SelectItem>
          {members.map(member => <MemberItem key={member.id} member={member} />)}
        </FilterRow>

        <FilterRow
          label={t("listSettings.filters.assignedByFilter")}
          value={filterAssignedBy}
          onChange={(value) => {
            setFilterAssignedBy(value)
            onUpdate({ ...list, filterAssignedBy: value })
          }}
        >
          <SelectItem value="all">{t('listSettings.filters.allCreators')}</SelectItem>
          <SelectItem value="current_user">{currentUserLabel}</SelectItem>
          {members.map(member => <MemberItem key={member.id} member={member} />)}
        </FilterRow>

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

        <FilterRow
          label={t("listSettings.filters.repeatingFilter")}
          value={filterRepeating}
          onChange={(value) => {
            setFilterRepeating(value)
            onUpdate({ ...list, filterRepeating: value })
          }}
        >
          {REPEATING_FILTER_ITEMS.map(([value, color, key]) => (
            <SelectItem key={value} value={value}><span className={color}>{t(key)}</span></SelectItem>
          ))}
        </FilterRow>

        <FilterRow
          label={t("listSettings.filters.listFilter")}
          value={filterInLists}
          onChange={(value) => {
            setFilterInLists(value)
            onUpdate({ ...list, filterInLists: value })
          }}
        >
          <SelectItem value="dont_filter"><span className="text-category-blue">{t('listSettings.show.allTasks')}</span></SelectItem>
          <SelectItem value="in_list"><span className="text-category-green">{t('listSettings.filters.inAnyList')}</span></SelectItem>
          <SelectItem value="not_in_list"><span className="text-category-orange">{t('listSettings.filters.notInAnyList')}</span></SelectItem>
          {namedLists.map(other => (
            <SelectItem key={other.id} value={inListsFilterFor(other.id)}>
              <span className="text-category-purple">{t('listSettings.filters.alsoInList', { name: other.name })}</span>
            </SelectItem>
          ))}
        </FilterRow>

        {(clearsToDefault ? !followsDefault : hasActiveFilters) && (
          <div className="flex justify-end">
            <Button
              variant="ghost"
              size="sm"
              onClick={clearAllFilters}
              className="text-xs text-brand hover:text-brand-hover"
            >
              {t('common.clearAll')}
            </Button>
          </div>
        )}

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
      </div>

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
