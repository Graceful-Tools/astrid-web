/**
 * ADEV-999, then ADEV-1270: a column's header is one height on both boards. The project board used to
 * pass its own; it is now the list board's own column, so there is one size and no override.
 */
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
  it("keeps the list board's minimum height", () => {
    expect(renderColumn()).toContain("min-h-18")
  })
})
