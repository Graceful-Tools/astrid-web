"use client"

import { FilterCircleIcon } from "@/components/ui/header-icons"
import type { DueDateWindow } from "@/lib/date-filter-utils"
import React from "react"
import { useTranslations } from "@/lib/i18n/client"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Select, SelectContent, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Checkbox } from "@/components/ui/checkbox"
import { SettingsModalShell } from "./list-settings/SettingsModalShell"
import {
  COMPLETION_FILTER_OPTIONS,
  DUE_DATE_FILTER_OPTIONS,
  FILTER_TRIGGER_CLASS,
  FilterSelectItems,
  PRIORITY_FILTER_OPTIONS,
  SORT_BY_OPTIONS,
  visibleOptions,
} from "./list-settings/filter-options"
import { SortAndFilterRows, type SortAndFilterValues } from "./list-settings/SortAndFilterRows"
import type { TaskList, User } from "../types/task"

interface FixedListSettingsPopoverProps {
  listId: string
  listName: string
  listDescription: string
  currentUser: User
  availableUsers: User[]
  open: boolean
  onOpenChange: (open: boolean) => void
  // Filter and sort props
  filterPriority: number[]
  setFilterPriority: (priority: number[]) => void
  filterAssignee: string[]
  setFilterAssignee: (assignee: string[]) => void
  filterDueDate: DueDateWindow
  setFilterDueDate: (dueDate: DueDateWindow) => void
  filterCompletion: "completed" | "incomplete" | "all" | "default"
  setFilterCompletion: (completion: "completed" | "incomplete" | "all" | "default") => void
  sortBy: "auto" | "priority" | "when" | "completedAt" | "manual" | "createdAt" | "policy"
  setSortBy: (sort: "auto" | "priority" | "when" | "completedAt" | "manual" | "createdAt" | "policy") => void
  hasActiveFilters: boolean
  clearAllFilters: () => void
  myTasks: MyTasksSortAndFilters
  /** The lists My Tasks' List Membership names. */
  lists: TaskList[]
}

/** My Tasks keeps its view in the account's preferences, under a list's names (ADEV-1560). */
export interface MyTasksSortAndFilters {
  values: SortAndFilterValues
  onChange: (patch: Partial<SortAndFilterValues>) => void
  /** The preferences have not been read yet, so `values` are only the defaults. */
  loading?: boolean
}

export function FixedListSettingsPopover({
  listId,
  listName,
  listDescription,
  currentUser,
  availableUsers,
  open = false,
  onOpenChange = () => {},
  // Filter and sort props
  filterPriority = [],
  setFilterPriority = () => {},
  filterAssignee = [],
  setFilterAssignee = () => {},
  filterDueDate = "all",
  setFilterDueDate = () => {},
  filterCompletion = "all",
  setFilterCompletion = () => {},
  sortBy = "auto",
  setSortBy = () => {},
  hasActiveFilters = false,
  clearAllFilters = () => {},
  myTasks,
  lists,
}: FixedListSettingsPopoverProps) {
  const { t } = useTranslations()

  const getFixedListSpecificDefaults = () => {
    switch (listId) {
      case "today":
        return {
          title: t('listSettings.fixed.todayTitle'),
          description: t('listSettings.fixed.todayDescription'),
          fixedDueDate: "today" as const,
          fixedDueDateLabel: t('listSettings.fixed.fixedDueDateToday')
        }
      case "my-tasks":
        return {
          title: t('listSettings.fixed.myTasksTitle'),
          description: t('listSettings.fixed.myTasksDescription'),
          fixedDueDate: null,
          fixedDueDateLabel: null
        }
      case "not-in-list":
        return {
          title: t('listSettings.fixed.unassignedTitle'),
          description: t('listSettings.fixed.unassignedDescription'),
          fixedDueDate: null,
          fixedDueDateLabel: null
        }
      case "assigned":
        return {
          title: t('listSettings.fixed.assignedTitle'),
          description: t('listSettings.fixed.assignedDescription'),
          fixedDueDate: null,
          fixedDueDateLabel: null
        }
      default:
        return {
          title: t('listSettings.listSettingsTitle'),
          description: t('listSettings.fixed.defaultDescription'),
          fixedDueDate: null,
          fixedDueDateLabel: null
        }
    }
  }

  const defaults = getFixedListSpecificDefaults()
  // A system list has no project, so no trade-off policy and no Policy sort (ADEV-281).
  const sortOptions = visibleOptions(SORT_BY_OPTIONS, false)

  return (
    <SettingsModalShell
      open={open}
      onOpenChange={onOpenChange}
      header={
        <>
          <FilterCircleIcon className="w-5 h-5 theme-text-muted" />
          <h2 className="text-lg font-semibold theme-text-primary">{defaults.title}</h2>
        </>
      }
      subtitle={<p className="theme-text-muted text-sm mt-2">{defaults.description}</p>}
      variant="sheet"
    >
      {listId === "my-tasks" ? (
        <div className="p-4 pb-8 md:pb-4 space-y-4">
          <SortAndFilterRows
            surface="myTasks"
            values={myTasks.values}
            onChange={myTasks.onChange}
            currentUser={currentUser}
            members={availableUsers}
            namedLists={lists.filter(list => !list.virtualListType && list.listType !== "status")}
            onClear={hasActiveFilters ? clearAllFilters : undefined}
          />
        </div>
      ) : (
      <div className="p-4 pb-8 md:pb-4 space-y-4">
          {/* Fixed Due Date Display (for Today view) */}
          {defaults.fixedDueDate && (
            <div className="bg-brand-subtle border border-brand/30 rounded-lg p-3">
              <div className="flex items-center space-x-2">
                <FilterCircleIcon className="w-4 h-4 text-brand" />
                <span className="text-sm font-medium text-theme-primary">
                  {defaults.fixedDueDateLabel}
                </span>
              </div>
              <p className="text-xs text-theme-primary mt-1">
                {t('listSettings.fixed.cannotChange', { name: listName })}
              </p>
            </div>
          )}

          {/* Sort By */}
          <div className="flex items-center justify-between mb-3">
            <Label className="text-sm theme-text-secondary">{t('listSettings.sortBy')}</Label>
            <Select value={sortBy} onValueChange={setSortBy}>
              <SelectTrigger className={FILTER_TRIGGER_CLASS}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="z-above-modal">
                <FilterSelectItems options={sortOptions} />
              </SelectContent>
            </Select>
          </div>

          {/* Filter by Status */}
          <div className="flex items-center justify-between mb-3">
            <Label className="text-sm theme-text-secondary">{t('listSettings.showTasks')}</Label>
            <Select value={filterCompletion} onValueChange={setFilterCompletion}>
              <SelectTrigger className={FILTER_TRIGGER_CLASS}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="z-above-modal">
                <FilterSelectItems options={COMPLETION_FILTER_OPTIONS} />
              </SelectContent>
            </Select>
          </div>

          {/* Filter by Priority */}
          <div className="flex items-center justify-between mb-3">
            <Label className="text-sm theme-text-secondary">{t('listSettings.priorityFilter')}</Label>
            <Select 
              value={filterPriority.length === 0 ? "all" : filterPriority[0]?.toString() || "all"} 
              onValueChange={(value) => {
                if (value === "all") {
                  setFilterPriority([])
                } else {
                  setFilterPriority([Number(value)])
                }
              }}
            >
              <SelectTrigger className={FILTER_TRIGGER_CLASS}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="z-above-modal">
                <FilterSelectItems options={PRIORITY_FILTER_OPTIONS} />
              </SelectContent>
            </Select>
          </div>

          {/* Filter by Assignee */}
          <div className="flex items-start justify-between mb-3">
            <Label className="text-sm theme-text-secondary mt-2">{t('listSettings.assigneeFilter')}</Label>
            <div className="space-y-1 max-h-24 overflow-y-auto">
              {availableUsers.map((user) => (
                <div key={user.id} className="flex items-center space-x-2">
                  <Checkbox
                    id={`assignee-${user.id}`}
                    checked={filterAssignee.includes(user.id)}
                    onCheckedChange={(checked) => {
                      if (checked) {
                        setFilterAssignee([...filterAssignee, user.id])
                      } else {
                        setFilterAssignee(filterAssignee.filter(a => a !== user.id))
                      }
                    }}
                  />
                  <label htmlFor={`assignee-${user.id}`} className="text-xs flex items-center space-x-1">
                    <Avatar className="w-3 h-3">
                      <AvatarImage src={user.image || undefined} />
                      <AvatarFallback className="text-xs">
                        {user.name?.charAt(0) || user.email?.charAt(0)}
                      </AvatarFallback>
                    </Avatar>
                    <span>{user.name || user.email}</span>
                  </label>
                </div>
              ))}
            </div>
          </div>

          {/* Due Date Filter (only show if not Today view) */}
          {!defaults.fixedDueDate && (
            <div className="flex items-center justify-between mb-3">
              <Label className="text-sm theme-text-secondary">{t('listSettings.dueDateFilter')}</Label>
              <Select value={filterDueDate} onValueChange={setFilterDueDate}>
                <SelectTrigger className={FILTER_TRIGGER_CLASS}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="z-above-modal">
                  <FilterSelectItems options={DUE_DATE_FILTER_OPTIONS} />
                </SelectContent>
              </Select>
            </div>
          )}

          {/* Clear Filters Button */}
          {hasActiveFilters && (
            <div className="pt-4 border-t theme-border">
              <Button
                variant="outline"
                size="sm"
                onClick={clearAllFilters}
                className="w-full text-warning hover:text-warning hover:bg-warning-subtle border-warning"
              >
                <FilterCircleIcon className="w-4 h-4 mr-2" />
                {t('listSettings.filters.clearAllFilters')}
              </Button>
            </div>
          )}
      </div>
      )}
    </SettingsModalShell>
  )
}
