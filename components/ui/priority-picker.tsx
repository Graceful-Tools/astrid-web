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
}

export function PriorityPicker({ value, onChange, disabled = false }: PriorityPickerProps) {
  return (
    <div className="flex space-x-2 mt-1 col-span-2">
      {PRIORITY_GLYPHS.map((glyph, priority) => (
        <Button
          key={priority}
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => onChange(priority)}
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
