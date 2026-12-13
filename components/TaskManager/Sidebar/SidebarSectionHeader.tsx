"use client"

import { ChevronRight } from "lucide-react"
import { useTranslations } from "@/lib/i18n/client"

interface SidebarSectionHeaderProps {
  /** Section title, already translated. */
  title: string
  hidden: boolean
  onToggle: () => void
  testId: string
  /** The sidebar's section-heading type style, so every heading reads alike. */
  typographyClassName: string
}

/**
 * A sidebar section heading that hides and shows its rows (ADEV-889; core D79).
 * The whole heading row is the hit target, with the same chevron as a project section.
 */
export function SidebarSectionHeader({ title, hidden, onToggle, testId, typographyClassName }: SidebarSectionHeaderProps) {
  const { t } = useTranslations()
  return (
    <button
      type="button"
      className={`${typographyClassName} mb-2 flex w-full items-center justify-between gap-1 px-2 text-left hover:theme-text-primary`}
      aria-expanded={!hidden}
      aria-label={t(hidden ? "navigation.showSection" : "navigation.hideSection", { name: title })}
      data-testid={testId}
      onClick={onToggle}
    >
      <span className="min-w-0 truncate">{title}</span>
      <ChevronRight
        aria-hidden="true"
        className={`h-4 w-4 shrink-0 transition-transform duration-fast ${hidden ? "" : "rotate-90"}`}
      />
    </button>
  )
}
