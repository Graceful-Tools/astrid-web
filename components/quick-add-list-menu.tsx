"use client"

/**
 * The quick-add sheet's List row control (ADEV-930; iOS ADEV-927 is the design, astrid-core
 * CONTRACTS D78): a menu that fills its row — the list's dot, its name on one line, a chevron at
 * the trailing edge.
 */
import { ChevronsUpDown } from "lucide-react"
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select"
import { DEFAULT_LIST_COLOR } from "@/lib/brand/colors"
import type { TaskList } from "@/types/task"

export interface QuickAddListMenuProps {
  choices: TaskList[]
  selectedListId: string
  onPick: (listId: string) => void
  /** The row's name, for the accessibility label. */
  label: string
}

export function QuickAddListMenu({ choices, selectedListId, onPick, label }: QuickAddListMenuProps) {
  const selected = choices.find(list => list.id === selectedListId) ?? choices[0]
  if (!selected) return null
  return (
    <Select value={selected.id} onValueChange={onPick}>
      <SelectTrigger
        aria-label={label}
        data-testid="quick-add-list-menu"
        className="h-10 gap-2 rounded-full bg-theme-surface theme-border [&>svg]:hidden"
      >
        <span
          aria-hidden="true"
          className="h-2.5 w-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: selected.color || DEFAULT_LIST_COLOR }}
        />
        <span className="min-w-0 flex-1 truncate text-left text-sm font-medium text-theme-primary">{selected.name}</span>
        <ChevronsUpDown aria-hidden="true" className="h-4 w-4 shrink-0 text-brand" />
      </SelectTrigger>
      <SelectContent>
        {choices.map(list => (
          <SelectItem key={list.id} value={list.id}>
            {list.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
