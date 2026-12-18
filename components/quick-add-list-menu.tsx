"use client"

/**
 * The quick-add sheet's List row control (ADEV-930; iOS ADEV-927 is the design, astrid-core
 * CONTRACTS D78): a menu that fills its row — the list's dot, its name on one line, a chevron at
 * the trailing edge. A native <select> sits over it, so a phone opens its own picker and a
 * keyboard reaches it like any field.
 */
import { ChevronsUpDown } from "lucide-react"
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
    <div className="relative flex h-10 w-full items-center gap-2 rounded-full border theme-border bg-theme-surface px-3">
      <span
        aria-hidden="true"
        className="h-2.5 w-2.5 shrink-0 rounded-full"
        style={{ backgroundColor: selected.color || DEFAULT_LIST_COLOR }}
      />
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-theme-primary">{selected.name}</span>
      <ChevronsUpDown aria-hidden="true" className="h-4 w-4 shrink-0 text-brand" />
      <select
        aria-label={label}
        data-testid="quick-add-list-menu"
        value={selected.id}
        onChange={event => onPick(event.target.value)}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      >
        {choices.map(list => (
          <option key={list.id} value={list.id}>
            {list.name}
          </option>
        ))}
      </select>
    </div>
  )
}
