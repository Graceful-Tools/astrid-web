import React from "react"

/** iOS's section header: caption1, secondary, as written at every size, as the Mac is (ADEV-836 S6, ADEV-1139). Every sidebar heading, project names included, wears it (ADEV-893). */
export const SIDEBAR_SECTION_HEADER = "text-caption1 font-medium text-theme-secondary sidebar-section-title"

/** Rows and the brand header share one left edge (20 px) and one right edge (ADEV-893). `sidebar-row` is the Mac's row height on a desktop with a mouse (ADEV-1158). */
export const SIDEBAR_ROW_PADDING = "sidebar-row px-2"

/** The rows of one section. In the phone and tablet drawer each is a card on the page colour, as in the apps: `.app-sidebar-mobile .sidebar-group` (ADEV-1116). */
export const SIDEBAR_GROUP = "sidebar-group space-y-1"

/** Every row's task count sits in this slot, right-aligned, so counts and a section's chevron share one right edge (ADEV-893). */
export function SidebarCountSlot({ children }: { children: React.ReactNode }) {
  return <span className="w-8 shrink-0 flex items-center justify-end">{children}</span>
}

/** The second-from-right icon (shared/public marker, a project's +) sits in this slot: one column on every row (ADEV-893). */
export function SidebarTrailingIconSlot({ children }: { children: React.ReactNode }) {
  return <span className="w-4 shrink-0 flex items-center justify-center">{children}</span>
}

/** The sidebar's fixed icon column, as wide as the 28 px logo, so names line up on every row (ADEV-836, iOS ListRowView). */
export function SidebarIconColumn({ children }: { children: React.ReactNode }) {
  return (
    <span data-testid="sidebar-icon-column" className="w-7 shrink-0 flex items-center justify-center">
      {children}
    </span>
  )
}
