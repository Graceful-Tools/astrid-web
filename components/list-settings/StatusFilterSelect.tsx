"use client"

import React from "react"
import { ChevronDown } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useProjectCustomStates } from "@/hooks/useProjectCustomStates"
import { useTranslations } from "@/lib/i18n/client"
import { getProjectBoardColumns } from "@/lib/project-status"
import { formatHiddenStatuses, parseHiddenStatuses, toggleHiddenStatus } from "@/lib/status-filter"
import { FILTER_TRIGGER_CLASS } from "./filter-options"

/**
 * "Board state" in Sort & Filters (ADEV-397): a multi-select over the board's columns, every
 * one ticked until you untick it. Hide Waiting and Done, or untick all but Waiting. Custom
 * states are listed with the built-in ones, because the columns are the board's own.
 */
export function StatusFilterSelect({
  projectId,
  value,
  onChange,
  testId,
}: {
  /** The project whose board states are offered; without one, the built-in states. */
  projectId: string | null | undefined
  /** The hidden columns, as saved. */
  value: string
  onChange: (value: string | null) => void
  testId: string
}) {
  const { t } = useTranslations()
  const customStates = useProjectCustomStates(projectId)
  const columns = React.useMemo(() => getProjectBoardColumns(customStates), [customStates])
  const hidden = parseHiddenStatuses(value)
  const shown = columns.filter(column => !hidden.includes(column.id))
  const label = t("listSettings.filters.statusFilter")

  const summary =
    hidden.length === 0
      ? t("listSettings.filters.allStatuses")
      : shown.length === 1
        ? shown[0].name
        : t("listSettings.filters.statusesShown", { shown: String(shown.length), total: String(columns.length) })

  return (
    <div className="flex items-center justify-between gap-3" data-testid={testId}>
      <Label className="text-sm theme-text-secondary">{label}</Label>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            aria-label={label}
            className={`${FILTER_TRIGGER_CLASS} justify-between font-normal`}
          >
            <span>{summary}</span>
            <ChevronDown className="h-4 w-4 opacity-50" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="z-above-modal min-w-48">
          {columns.map(column => (
            <DropdownMenuCheckboxItem
              key={column.id}
              checked={!hidden.includes(column.id)}
              // Keep the menu open: hiding two or three states is several taps.
              onSelect={event => event.preventDefault()}
              onCheckedChange={() => onChange(formatHiddenStatuses(toggleHiddenStatus(hidden, column.id)))}
            >
              {column.name}
            </DropdownMenuCheckboxItem>
          ))}
          {hidden.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem
                checked={false}
                onSelect={event => event.preventDefault()}
                onCheckedChange={() => onChange(null)}
              >
                {t("listSettings.filters.showAllStatuses")}
              </DropdownMenuCheckboxItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
