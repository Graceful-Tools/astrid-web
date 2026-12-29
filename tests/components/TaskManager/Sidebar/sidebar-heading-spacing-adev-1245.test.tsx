/** ADEV-1245: collapsed sidebar section headings sit at one equal pitch. */
import { vi } from "vitest"
import { render } from "@testing-library/react"
import { readFileSync } from "fs"
import { join } from "path"
import { SidebarSectionHeader } from "@/components/TaskManager/Sidebar/SidebarSectionHeader"

vi.mock("@/lib/i18n/client", () => ({ useTranslations: () => ({ t: (k: string) => k }) }))

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8")

describe("ADEV-1245 sidebar heading spacing", () => {
  it("a section heading carries the shared heading-row spacing and no margin of its own", () => {
    const { container } = render(
      <SidebarSectionHeader title="Lists" hidden onToggle={() => {}} testId="t" typographyClassName="x" />,
    )
    const row = container.firstElementChild as HTMLElement
    expect(row.className).toContain("sidebar-heading-row")
    expect(row.className).not.toMatch(/\bm[tb]-/)
  })

  it("project headings share the row and section wrappers add no spacing of their own", () => {
    expect(read("components/TaskManager/Sidebar/ProjectsSection.tsx")).toContain("sidebar-heading-row")
    expect(read("components/TaskManager/Sidebar/LeftSidebar.tsx")).not.toMatch(/sidebar-section p-3 mt-4/)
  })

  it("the wrapper above Favorites has no bottom padding, so the gap after Favorites matches the others", () => {
    const src = read("components/TaskManager/Sidebar/LeftSidebar.tsx")
    expect(src).not.toMatch(/<div className="p-3">\s*<div className="space-y-1">/)
    expect(src).toMatch(/<div className="px-3 pt-3">\s*<div className="space-y-1">/)
  })
})
