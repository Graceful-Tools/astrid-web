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
import { FILTER_TRIGGER_CLASS } from "./filter-options"
import type { FilterToggles } from "./sort-and-filter-groups"

/**
 * A multi-select filter in Sort & Filters: Board state (ADEV-397), and any core adds. Every switch
 * is on until you turn it off, and carries the whole value a tap saves, as core answers it.
 */
export function FilterToggleRow({
  label,
  summary,
  showAllLabel,
  multi,
  onChange,
  testId,
}: {
  label: string
  /** What the closed control says. */
  summary: string
  showAllLabel: string | null
  multi: FilterToggles
  onChange: (value: string | null) => void
  testId: string
}) {
  const { toggles, showAll } = multi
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
          {toggles.map(toggle => (
            <DropdownMenuCheckboxItem
              key={toggle.id}
              checked={toggle.isShown}
              // Keep the menu open: hiding two or three states is several taps.
              onSelect={event => event.preventDefault()}
              onCheckedChange={() => onChange(toggle.value)}
            >
              {toggle.title}
            </DropdownMenuCheckboxItem>
          ))}
          {showAll && showAllLabel && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem
                checked={false}
                onSelect={event => event.preventDefault()}
                onCheckedChange={() => onChange(showAll.value)}
              >
                {showAllLabel}
              </DropdownMenuCheckboxItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
