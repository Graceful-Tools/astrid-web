/**
 * @vitest-environment jsdom
 *
 * ADEV-701: with any filter on, the Sort & Filters button says so, on the list and on the board
 * (one button serves both), so a board with hidden cards never looks complete.
 */
import { describe, it, expect, vi } from "vitest"
import { render, screen } from "@testing-library/react"

import { ListSortFiltersButton } from "@/components/TaskManager/MainContent/ListHeaderActions"

describe("ListSortFiltersButton filters-on state (ADEV-701)", () => {
  it("shows no marker when no filter is on", () => {
    render(<ListSortFiltersButton onOpen={vi.fn()} />)
    expect(screen.queryByTestId("list-sort-filters-on")).toBeNull()
  })

  it("shows the marker when a filter is on", () => {
    render(<ListSortFiltersButton onOpen={vi.fn()} filtersOn />)
    expect(screen.getByTestId("list-sort-filters-on")).toBeTruthy()
  })
})
