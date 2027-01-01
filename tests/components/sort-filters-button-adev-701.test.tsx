/**
 * @vitest-environment jsdom
 *
 * ADEV-701: with any filter on, the Sort & Filters button says so.
 * ADEV-1681: to a screen reader only. Nothing is drawn, as on iPhone and iPad (ADEV-1165): the dot
 * it used to draw read as something odd on the button ("a weird blue dot").
 */
import { describe, it, expect, vi } from "vitest"
import { render, screen } from "@testing-library/react"

import { ListSortFiltersButton } from "@/components/TaskManager/MainContent/ListHeaderActions"

describe("ListSortFiltersButton filters-on state (ADEV-701)", () => {
  it("says nothing when no filter is on", () => {
    render(<ListSortFiltersButton onOpen={vi.fn()} />)
    expect(screen.queryByTestId("list-sort-filters-on")).toBeNull()
  })

  it("tells a screen reader when a filter is on, and draws nothing (ADEV-1681)", () => {
    render(<ListSortFiltersButton onOpen={vi.fn()} filtersOn />)
    const marker = screen.getByTestId("list-sort-filters-on")
    expect(marker.textContent).not.toBe("")
    expect(marker.className).toBe("sr-only")
    expect(screen.getByTestId("list-sort-filters-button")).toHaveAccessibleDescription(marker.textContent ?? "")
  })
})
