"use client"

/**
 * The quick-add sheet's List row control (ADEV-930; iOS ADEV-927 is the design, astrid-core
 * CONTRACTS D78): a menu that fills its row — the list's dot, its name on one line, a chevron at
 * the trailing edge — with a check on the current list among its choices.
 */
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

function ListName({ list }: { list: TaskList }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span
        aria-hidden="true"
        className="h-2.5 w-2.5 shrink-0 rounded-full"
        style={{ backgroundColor: list.color || DEFAULT_LIST_COLOR }}
      />
      <span className="truncate">{list.name}</span>
    </span>
  )
}

export function QuickAddListMenu({ choices, selectedListId, onPick, label }: QuickAddListMenuProps) {
  const selected = choices.find(list => list.id === selectedListId) ?? choices[0]
  if (!selected) return null
  return (
    <Select value={selected.id} onValueChange={onPick}>
      <SelectTrigger
        aria-label={label}
        data-testid="quick-add-list-menu"
        className="rounded-full bg-theme-surface font-medium text-theme-primary"
      >
        <ListName list={selected} />
      </SelectTrigger>
      <SelectContent>
        {choices.map(list => (
          <SelectItem key={list.id} value={list.id}>
            <ListName list={list} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
