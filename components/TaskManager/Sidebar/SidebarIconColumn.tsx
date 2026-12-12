import React from "react"

/** The sidebar's fixed icon column, as wide as the 28 px logo, so names line up on every row (ADEV-836, iOS ListRowView). */
export function SidebarIconColumn({ children }: { children: React.ReactNode }) {
  return (
    <span data-testid="sidebar-icon-column" className="w-7 shrink-0 flex items-center justify-center">
      {children}
    </span>
  )
}
