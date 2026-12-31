"use client"

/**
 * The sort and filter rows of Sort & Filters, for a list, a project (ADEV-1442) and My Tasks
 * (ADEV-1560): one set of rows, so a filter cannot be on one and missing from another. The caller
 * holds the values and saves each change: on the list (`ListSortAndFilters`), with the person's
 * project view (`ProjectSortAndFiltersPopover`) or in their My Tasks preferences
 * (`FixedListSettingsPopover`).
 *
 * Which rows there are, their choices and their order are astrid-core's (ADEV-1450,
 * ./sort-and-filter-groups). This file adds what core leaves to the client: the words and colours,
 * the people Assignee and Assigned by name, and Sort drawn first (AWTD-1271).
 */
import React from "react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { SelectItem } from "@/components/ui/select"
import { useCoreWords } from "@/hooks/use-core-words"
import { useProjectCustomStates } from "@/hooks/useProjectCustomStates"
import { FILTER_ROWS, FilterRow } from "@/components/list-settings/filter-options"
import { FilterToggleRow } from "@/components/list-settings/FilterToggleRow"
import {
  ALSO_IN_KEY,
  ALSO_IN_UNAVAILABLE_KEY,
  sortAndFilterGroups,
  STATES_ALL_KEY,
  STATES_SHOW_ALL_KEY,
  STATES_SHOWN_KEY,
  type FilterGroup,
  type FilterPick,
  type SortAndFilterSurface,
  type SortAndFilterValues,
} from "@/components/list-settings/sort-and-filter-groups"
import { projectViewCoreReady, subscribeProjectViewCore } from "@/lib/project-view"
import { useTranslations } from "@/lib/i18n/client"
import type { User } from "@/types/task"

export type { SortAndFilterValues }

/** Web's words for the core keys that are not one fixed choice of a row. */
const WEB_KEYS: Record<string, string> = {
  [ALSO_IN_KEY]: "listSettings.filters.alsoInList",
  [ALSO_IN_UNAVAILABLE_KEY]: "listSettings.filters.alsoInUnavailable",
  [STATES_ALL_KEY]: "listSettings.filters.allStatuses",
  [STATES_SHOWN_KEY]: "listSettings.filters.statusesShown",
  [STATES_SHOW_ALL_KEY]: "listSettings.filters.showAllStatuses",
}

/** The rows that also name people. */
const PEOPLE_FIELDS = ["filterAssignee", "filterAssignedBy"]

const optionFor = (field: string, value: string) => FILTER_ROWS[field]?.options.find(option => option.value === value)

/** The web string for a pick, or undefined for one only core has words for. */
const webKeyOf = (field: string, pick: FilterPick) => optionFor(field, pick.value)?.labelKey ?? WEB_KEYS[pick.titleKey]

/** Whether web has its own words for everything a group says. */
function hasWebWords(group: FilterGroup): boolean {
  if (!FILTER_ROWS[group.field]) return false
  if (group.kind === "single") return group.picks.every(pick => webKeyOf(group.field, pick))
  return [group.multi.summary.titleKey, group.multi.showAll?.titleKey].every(key => !key || WEB_KEYS[key])
}

type FilterMember = Pick<User, "id" | "name" | "email" | "image">

function MemberItem({ member }: { member: FilterMember }) {
  return (
    <SelectItem value={member.id}>
      <div className="flex items-center space-x-2 min-w-0">
        <Avatar className="w-4 h-4 shrink-0">
          <AvatarImage src={member.image || "/placeholder.svg"} />
          <AvatarFallback className="text-xs">
            {member.name?.charAt(0) || member.email?.charAt(0)}
          </AvatarFallback>
        </Avatar>
        <span className="truncate">{member.name || member.email}</span>
      </div>
    </SelectItem>
  )
}

export interface SortAndFilterRowsProps {
  surface: SortAndFilterSurface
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
  const customStates = useProjectCustomStates(projectId)
  // Core's answer replaces the stand-in once the browser build has loaded.
  React.useSyncExternalStore(subscribeProjectViewCore, projectViewCoreReady, () => false)
  const groups = sortAndFilterGroups({ surface, values, namedLists, projectId, customStates, policyStated })
  const coreWord = useCoreWords(!groups.every(hasWebWords))

  /** A core key in web's words, else core's; null until those have loaded. */
  const say = (coreKey: string, webKey: string | undefined, args: Record<string, string> = {}): string | null => {
    if (webKey) return t(webKey, args)
    const word = coreWord(coreKey)
    return word && Object.entries(args).reduce((text, [name, value]) => text.replace(`{${name}}`, () => value), word)
  }

  const row = (group: FilterGroup) => {
    const { field } = group
    const label = say(group.titleKey, FILTER_ROWS[field]?.labelKey)
    if (!label) return null
    const rowId = FILTER_ROWS[field]?.testId ?? `${field}-row`
    const testId = surface === "project" ? `project-${rowId}` : rowId
    const save = (value: string | null) => onChange({ [field]: value ?? "" })

    if (group.kind === "multi") {
      const { summary, showAll } = group.multi
      return (
        <FilterToggleRow
          key={field}
          label={label}
          testId={testId}
          multi={group.multi}
          summary={
            summary.title ??
            say(summary.titleKey ?? "", WEB_KEYS[summary.titleKey ?? ""], { shown: String(summary.shown), total: String(summary.total) }) ??
            `${summary.shown}/${summary.total}`
          }
          showAllLabel={showAll ? say(showAll.titleKey, WEB_KEYS[showAll.titleKey]) : null}
          onChange={save}
        />
      )
    }

    // Core names no people, so a person picked is ticked by the saved value.
    const selected = group.picks.find(pick => pick.isSelected)?.value ?? (values as unknown as Record<string, string>)[field] ?? ""
    return (
      <FilterRow key={field} label={label} value={selected} onChange={save} testId={testId}>
        {group.picks.map(pick => {
          const args: Record<string, string> = pick.title === undefined
            ? { name: currentUser?.name || currentUser?.email || "" }
            : { name: pick.title, list: pick.title }
          const text = say(pick.titleKey, webKeyOf(field, pick), args)
          if (!text) return null
          const color = optionFor(field, pick.value)?.className ?? (pick.titleKey === ALSO_IN_KEY ? "text-category-purple" : undefined)
          return (
            <SelectItem key={pick.value} value={pick.value}>
              {color ? <span className={color}>{text}</span> : text}
            </SelectItem>
          )
        })}
        {PEOPLE_FIELDS.includes(field) && members.map(member => <MemberItem key={member.id} member={member} />)}
      </FilterRow>
    )
  }

  // Most used first: how the tasks are ordered, and whether completed tasks show (AWTD-1271).
  const leading = ["sortBy", "filterCompletion"]
  const rest = groups.filter(group => !leading.includes(group.field))

  return (
    <>
      <div className="space-y-3">
        {leading.map(field => groups.find(group => group.field === field)).map(group => group && row(group))}
      </div>

      {/* The rest of the filters */}
      <div className="border-t theme-border pt-4 space-y-3">
        {rest.map(group => (
          <React.Fragment key={group.field}>
            {row(group)}
            {group.field === "filterHiddenStatuses" && listOnlyFilters}
          </React.Fragment>
        ))}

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
