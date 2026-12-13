import React from "react"

/** iOS's section header: caption1, secondary, upper case (ADEV-836 S6). Every sidebar heading, project names included, wears it (ADEV-893). */
export const SIDEBAR_SECTION_HEADER = "text-caption1 font-medium text-theme-secondary uppercase tracking-wide"

/** Rows and the brand header share one left edge (20 px) and one right edge (ADEV-893). */
export const SIDEBAR_ROW_PADDING = "px-2"

/** The sidebar's fixed icon column, as wide as the 28 px logo, so names line up on every row (ADEV-836, iOS ListRowView). */
export function SidebarIconColumn({ children }: { children: React.ReactNode }) {
  return (
    <span data-testid="sidebar-icon-column" className="w-7 shrink-0 flex items-center justify-center">
      {children}
    </span>
  )
}
