"use client"

/**
 * The sort and filter options, declared once (task 9377bc2c).
 *
 * `components/fixed-list-settings-popover.tsx` (system lists) and
 * `components/list-sort-and-filters.tsx` (user lists, mounted by
 * `list-settings-popover.tsx`) each spelled out the same four `<SelectItem>`
 * blocks, and they had drifted:
 *
 *   - the user-list popover has NO "Tomorrow" due-date option. The system-list
 *     one does. So the same filter offered a different set of dates depending
 *     on which list you were looking at, and nobody chose that;
 *   - the system-list copy is translated where keys exist, the user-list copy
 *     is hardcoded English throughout — the same string, once in i18n and once
 *     not;
 *   - "No due date" vs "No date" for the same value.
 *
 * That is the actual cost of the duplication, and it is why this is data rather
 * than two components rendering the same markup: a divergence in a list of
 * options is invisible in review, and a divergence in one array is not.
 *
 * Labels carry a `labelKey` where a translation exists today. The rest are
 * English literals, which is what both copies already were — moving them here
 * does not add hardcoded copy, it reduces it from two places to one. Giving the
 * remainder keys means 25 strings across twelve locales and is its own task.
 */

import React from "react"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { priorityTextClass } from "@/lib/design/priority"
import { useTranslations } from "@/lib/i18n/client"
import { MY_TASKS_DUE_DATE_VALUES, MY_TASKS_SORT_VALUES } from "@/lib/my-tasks-preferences"

export interface FilterOption {
  value: string
  /** Translation key, when one exists. */
  labelKey?: string
  /** Shown when there is no key, and as the fallback for a missing translation. */
  label: string
  /** Colour class, applied via a span exactly as both originals did. */
  className?: string
  /**
   * Offered only where the project states a trade-off policy (ADEV-281): `visibleOptions` drops it
   * otherwise. With no policy there is nothing to sort by, so there is no entry.
   */
  requiresPolicy?: boolean
}

/** The options to show: the ones that need a stated policy only when there is one. */
export function visibleOptions(options: readonly FilterOption[], policyStated: boolean): readonly FilterOption[] {
  return policyStated ? options : options.filter(option => !option.requiresPolicy)
}

/**
 * One width for every sort/filter dropdown, so the column of them lines up
 * (AWTD-1271). They ranged from w-32 to w-48, and the narrowest cut
 * "Incomplete + Recently completed" to "Incomplete …". A label that still
 * overflows clips beside the chevron rather than squeezing it.
 */
export const FILTER_TRIGGER_CLASS = "w-48 theme-input gap-2 [&>span]:min-w-0 [&>span]:truncate [&>span]:text-left [&>svg]:shrink-0"

/**
 * A label on the left, its dropdown on the right: the one row shape every Sort & Filters control
 * uses, a list's and a project's (ADEV-832).
 */
export function FilterRow({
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

/**
 * How the list is ordered. Mirrors `TaskList.sortBy`: the orders every client reads (lib/task-sort.ts).
 * "Who", "Completed" and "Incomplete" were web-only and retired in AWTD-1583 (astrid-core D33).
 */
export const SORT_BY_OPTIONS: readonly FilterOption[] = [
  { value: "auto", labelKey: "listSettings.sort.auto", label: "Auto" },
  { value: "priority", labelKey: "listSettings.sort.priority", label: "Priority" },
  { value: "when", labelKey: "listSettings.sort.date", label: "Date" },
  { value: "completedAt", labelKey: "listSettings.sort.recentlyCompleted", label: "Recently completed" },
  { value: "manual", labelKey: "listSettings.sort.manual", label: "Manual" },
  // The trade-off policy's order (ADEV-281, astrid-core D75): the label, then the owner's stated priorities.
  { value: "policy", labelKey: "listSettings.sort.policy", label: "Policy", requiresPolicy: true },
]

/** Which tasks are shown at all. */
export const COMPLETION_FILTER_OPTIONS: readonly FilterOption[] = [
  { value: "default", labelKey: "listSettings.show.default", label: "To-do + Done recently" },
  { value: "all", labelKey: "listSettings.show.allTasks", label: "All tasks" },
  { value: "completed", labelKey: "listSettings.show.completedOnly", label: "Done only" },
  { value: "incomplete", labelKey: "listSettings.show.incompleteOnly", label: "To-do only" },
]

/**
 * Priority, highest first.
 *
 * The colours match the priority marks used everywhere else in the product, so
 * they are part of the meaning here rather than decoration.
 */
export const PRIORITY_FILTER_OPTIONS: readonly FilterOption[] = [
  { value: "all", labelKey: "listSettings.priority.all", label: "All priorities", className: "text-brand" },
  { value: "3", labelKey: "listSettings.priority.highest", label: "!!! Highest", className: priorityTextClass(3) },
  { value: "2", labelKey: "listSettings.priority.high", label: "!! High", className: priorityTextClass(2) },
  { value: "1", labelKey: "listSettings.priority.medium", label: "! Medium", className: priorityTextClass(1) },
  { value: "0", labelKey: "listSettings.priority.low", label: "○ Low", className: priorityTextClass(0) },
]

/**
 * Due-date windows: the ones every client reads (lib/date-filter-utils.ts `DUE_DATE_WINDOWS`).
 *
 * One list for every popover, so an option cannot go missing from one quietly. "Tomorrow" and the
 * calendar week and month were web-only and retired in AWTD-1583 (astrid-core D35); a saved one
 * reads as the nearest of these (`coreDueDateWindow`).
 */
export const DUE_DATE_FILTER_OPTIONS: readonly FilterOption[] = [
  { value: "all", labelKey: "listSettings.due.allDates", label: "All dates", className: "text-brand" },
  { value: "overdue", labelKey: "listSettings.due.overdue", label: "Overdue", className: "text-overdue" },
  { value: "today", labelKey: "listSettings.due.today", label: "Today", className: "text-category-green" },
  { value: "this_week", labelKey: "listSettings.due.next7Days", label: "Next 7 days", className: "text-category-blue" },
  { value: "this_month", labelKey: "listSettings.due.next30Days", label: "Next 30 days", className: "text-category-purple" },
  { value: "no_date", labelKey: "listSettings.due.noDate", label: "No date", className: "text-theme-muted" },
]

/**
 * The subsets My Tasks offers: exactly what its preferences API stores
 * (lib/my-tasks-preferences.ts). The full lists offered "Recently completed",
 * "This calendar week" and "This calendar month" there, which the API
 * rejected, so the choice vanished on reload (AWTD-1324).
 */
export const MY_TASKS_SORT_BY_OPTIONS: readonly FilterOption[] =
  SORT_BY_OPTIONS.filter(option => MY_TASKS_SORT_VALUES.includes(option.value))
export const MY_TASKS_DUE_DATE_FILTER_OPTIONS: readonly FilterOption[] =
  DUE_DATE_FILTER_OPTIONS.filter(option => MY_TASKS_DUE_DATE_VALUES.includes(option.value))

/**
 * Render a set of options as `<SelectItem>`s.
 *
 * Must be used inside a `<SelectContent>`, the way the literal blocks it
 * replaces were.
 */
export function FilterSelectItems({ options }: { options: readonly FilterOption[] }) {
  const { t } = useTranslations()

  return (
    <>
      {options.map(option => {
        // `t` answers with the key itself when a translation is missing, which
        // would put "listSettings.due.noDate" on screen. Fall back to the
        // English label instead.
        const translated = option.labelKey ? t(option.labelKey) : option.label
        const label = translated === option.labelKey ? option.label : translated

        return (
          <SelectItem key={option.value} value={option.value}>
            {option.className ? <span className={option.className}>{label}</span> : label}
          </SelectItem>
        )
      })}
    </>
  )
}
