"use client"

/**
 * The board-state chips, one component (ADEV-158).
 *
 * Task details (`TaskDetailBoardStateRow`) and the quick changer
 * (`PriorityAssigneePicker`) drew the same chips at two heights, 32 and 36 px,
 * at 14 px text with a solid brand fill when selected. iOS has one,
 * `ProjectStateQuickPicker`: 12 pt text, 12/8 padding, and a selected chip that
 * is a wash of the accent. This is that, so a change to the chip is made once.
 */
import { ChevronDown } from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { boardColumnBlurb, boardColumnLabel } from "@/lib/board-column-labels"
import { useTranslations } from "@/lib/i18n/client"

interface BoardStatePickerProps {
  columns: readonly { id: string; name: string; description?: string | null }[]
  selectedColumnId: string | null | undefined
  onSelect: (columnId: string) => void
  /** Names the group for assistive tech; give one of `ariaLabel` / `ariaLabelledBy`. */
  ariaLabel?: string
  ariaLabelledBy?: string
  /** Prefix for each chip's `data-testid` (`<prefix>-<column id>`). */
  testIdPrefix?: string
  /**
   * `chips` (default) shows every state at once, for the one-tap quick changer.
   * `dropdown` shows the current state and opens a menu of the rest, for the task
   * details row, where a board with many columns would wrap into a wall of chips
   * (ADEV-928, matching iOS).
   */
  variant?: "chips" | "dropdown"
}

export function boardStateChipClass(isSelected: boolean): string {
  return `px-3 py-2 rounded-lg text-xs font-medium transition-all duration-fast active:scale-95 ${
    isSelected
      ? "bg-brand/20 text-brand"
      : "bg-transparent border-2 border-theme-button text-theme-secondary"
  }`
}

export function BoardStatePicker({
  columns,
  selectedColumnId,
  onSelect,
  ariaLabel,
  ariaLabelledBy,
  testIdPrefix,
  variant = "chips",
}: BoardStatePickerProps) {
  const { t } = useTranslations()
  if (variant === "dropdown") {
    const current = columns.find(column => column.id === selectedColumnId)
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid={testIdPrefix ? `${testIdPrefix}-trigger` : undefined}
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            className={`${boardStateChipClass(true)} inline-flex items-center gap-1`}
          >
            {current ? boardColumnLabel(current, t) : ""}
            <ChevronDown className="w-3 h-3" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuRadioGroup value={selectedColumnId ?? ""} onValueChange={onSelect}>
            {columns.map(column => (
              <DropdownMenuRadioItem
                key={column.id}
                value={column.id}
                data-testid={testIdPrefix ? `${testIdPrefix}-${column.id}` : undefined}
                title={boardColumnBlurb(column, t) || undefined}
              >
                {boardColumnLabel(column, t)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }
  return (
    <div
      className="flex flex-wrap gap-2"
      role="group"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
    >
      {columns.map(column => {
        const isSelected = selectedColumnId === column.id
        return (
          <button
            key={column.id}
            type="button"
            data-testid={testIdPrefix ? `${testIdPrefix}-${column.id}` : undefined}
            onClick={() => onSelect(column.id)}
            aria-pressed={isSelected}
            title={boardColumnBlurb(column, t) || undefined}
            className={boardStateChipClass(isSelected)}
          >
            {boardColumnLabel(column, t)}
          </button>
        )
      })}
    </div>
  )
}
