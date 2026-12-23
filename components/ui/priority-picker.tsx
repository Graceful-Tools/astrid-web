import { Button } from "./button"
import { Label } from "./label"
import { priorityFillClass, priorityOutlineClass } from "@/lib/design/priority"
import { PRIORITY_GLYPHS } from "@/lib/priority-glyph"

interface PriorityPickerProps {
  value: number
  onChange: (priority: number) => void
  label?: string
  showLabel?: boolean
  className?: string
  /**
   * Render the controls inert AND visibly unavailable. Defaults false, so
   * existing callers are unchanged.
   *
   * Added because task detail's read-only mode gated every other field's click
   * but rendered this component ungated, leaving priority editable to viewers
   * who could not edit anything else. (Task 72cb4a13.)
   */
  disabled?: boolean
  /**
   * `row` is the field in task details and list settings. `sheet` is the same
   * four choices as the options sheet and quick add draw them: larger squares
   * for a thumb (task 8599e136). One component, two sizes (ADEV-947); the sheet
   * used to keep its own copy of the buttons.
   */
  variant?: 'row' | 'sheet'
  /** Names each choice for a screen reader, e.g. "Priority 2". */
  choiceLabel?: (priority: number) => string
}

export function PriorityPicker({
  value,
  onChange,
  disabled = false,
  variant = 'row',
  choiceLabel,
}: PriorityPickerProps) {
  if (variant === 'sheet') {
    return (
      <div className="flex justify-between gap-3">
        {PRIORITY_GLYPHS.map((glyph, priority) => {
          const isSelected = value === priority
          return (
            <button
              key={priority}
              type="button"
              disabled={disabled}
              onClick={() => onChange(priority)}
              /* A rounded SQUARE, not a stretched bar (task 8599e136).
                 `flex-1` made each option as wide as a quarter of the
                 screen; a priority chip carries one or three characters
                 and reads better as a fixed square. */
              className={`h-12 w-12 rounded-xl flex items-center justify-center font-medium text-lg transition-all duration-fast active:scale-95 ${
                isSelected
                  ? `${priorityFillClass(priority)} text-white`
                  : `bg-transparent border-2 ${priorityOutlineClass(priority)}`
              }`}
              aria-label={choiceLabel?.(priority)}
              aria-pressed={isSelected}
            >
              {glyph}
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <div className="flex space-x-2 mt-1 col-span-2">
      {PRIORITY_GLYPHS.map((glyph, priority) => (
        <Button
          key={priority}
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => onChange(priority)}
          aria-label={choiceLabel?.(priority)}
          className={`w-10 h-10 flex items-center justify-center ${
            value === priority
              ? `${priorityFillClass(priority)} hover:brightness-90 active:brightness-90 text-white! hover:text-white! active:text-white!`
              : `bg-transparent ${priorityOutlineClass(priority)} hover:bg-theme-hover`
          }`}
        >
          <span>{glyph}</span>
        </Button>
      ))}
    </div>
  )
}
