/**
 * ADEV-999: the project board's cells share one header height, so a column whose blurb wraps
 * cannot push its cell's body and quick-add out of line with its neighbours.
 */
import React from "react"
import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { BoardColumn } from "@/components/board-column"

vi.mock("@/lib/i18n/client", () => ({ useTranslations: () => ({ t: (key: string) => key }) }))

const column = { id: "ready", kind: "status", label: "Ready" } as never

function renderColumn(headerSizeClassName?: string) {
  render(
    <BoardColumn
      column={column}
      tasks={[]}
      renderCard={() => null}
      headerTestId="header"
      headerSizeClassName={headerSizeClassName}
      onDrop={() => {}}
    />,
  )
  return screen.getByTestId("header").className
}

describe("BoardColumn header height (ADEV-999)", () => {
  it("keeps the list board's minimum height by default", () => {
    expect(renderColumn()).toContain("min-h-18")
  })

  it("takes a fixed height from the project board", () => {
    const className = renderColumn("h-24")
    expect(className).toContain("h-24")
    expect(className).not.toContain("min-h-18")
  })
})
