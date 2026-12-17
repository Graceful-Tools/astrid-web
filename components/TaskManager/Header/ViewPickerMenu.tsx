"use client"

/**
 * The menu half of the desktop List / Board / Messages picker (ADEV-928).
 *
 * Its own file so `TaskViewToggle` can load it with `next/dynamic`: the Radix dropdown is
 * ~30 KiB of first load that every list route would otherwise pay for a menu opened rarely.
 * The toggle draws the trigger itself, and this wraps it.
 */
import type { ComponentType, ReactNode } from "react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

export interface ViewPickerItem {
  segment: string
  label: string
  Icon: ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" | "false" }>
}

export default function ViewPickerMenu({
  trigger,
  items,
  current,
  onSelect,
}: {
  trigger: ReactNode
  items: ViewPickerItem[]
  current: string
  onSelect: (segment: string) => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup value={current} onValueChange={onSelect}>
          {items.map(({ segment, label, Icon }) => (
            <DropdownMenuRadioItem key={segment} value={segment} data-segment={segment} data-testid={`header-view-option-${segment}`}>
              <Icon className="mr-2 h-4 w-4" aria-hidden="true" />
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
