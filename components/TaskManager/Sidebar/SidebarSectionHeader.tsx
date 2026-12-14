"use client"

import type { ReactNode } from "react"
import { ChevronRight } from "lucide-react"
import { useTranslations } from "@/lib/i18n/client"
import { SidebarTrailingIconSlot } from "./SidebarIconColumn"

interface SidebarSectionHeaderProps {
  /** Section title, already translated. */
  title: string
  hidden: boolean
  onToggle: () => void
  testId: string
  /** The sidebar's section-heading type style, so every heading reads alike. */
  typographyClassName: string
  /** A control between the title and the chevron, such as the Lists "+" (ADEV-908). It sits in the trailing icon column, over the shared/public marker and a project's "+" (ADEV-909). */
  action?: ReactNode
}

/**
 * A sidebar section heading that hides and shows its rows (ADEV-889; core D79).
 * The title and the chevron both toggle, with the same chevron as a project section.
 */
export function SidebarSectionHeader({ title, hidden, onToggle, testId, typographyClassName, action }: SidebarSectionHeaderProps) {
  const { t } = useTranslations()
  const label = t(hidden ? "navigation.showSection" : "navigation.hideSection", { name: title })
  return (
    <div className="mb-2 flex w-full items-center px-2">
      <button
        type="button"
        className={`${typographyClassName} min-w-0 flex-1 truncate text-left`}
        aria-hidden="true"
        tabIndex={-1}
        onClick={onToggle}
      >
        {title}
      </button>
      {action && (
        <span className="mr-2 flex shrink-0">
          <SidebarTrailingIconSlot>{action}</SidebarTrailingIconSlot>
        </span>
      )}
      <button
        type="button"
        className={`${typographyClassName} flex h-6 w-8 shrink-0 items-center justify-end`}
        aria-expanded={!hidden}
        aria-label={label}
        data-testid={testId}
        onClick={onToggle}
      >
        <ChevronRight
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 transition-transform duration-fast ${hidden ? "" : "rotate-90"}`}
        />
      </button>
    </div>
  )
}
