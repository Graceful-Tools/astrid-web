/**
 * ADEV-999, then ADEV-1270: a column's header is one height on both boards. The project board used to
 * pass its own; it is now the list board's own column, so there is one size and no override.
 */
import { readFileSync } from "node:fs"
import React from "react"
import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { BoardColumn } from "@/components/board-column"

vi.mock("@/lib/i18n/client", () => ({ useTranslations: () => ({ t: (key: string) => key }) }))

const column = { id: "ready", kind: "status", label: "Ready" } as never

function renderColumn() {
  render(
    <BoardColumn
      column={column}
      tasks={[]}
      renderCard={() => null}
      headerTestId="header"
      onDrop={() => {}}
    />,
  )
  return screen.getByTestId("header").className
}

describe("BoardColumn header height (ADEV-999)", () => {
  it("takes its minimum height from the stylesheet, padding on top of a wrapped blurb", () => {
    expect(renderColumn()).not.toContain("min-h-18")
    expect(readFileSync("styles/components.css", "utf8")).toMatch(
      /\.board-column-header \{[^}]*min-height: calc\(var\(--board-column-header-padding-top\) \+ var\(--board-column-header-padding-bottom\) \+ 4rem\)/
    )
  })
})
