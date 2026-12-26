/**
 * ADEV-838: the web board's leftovers from the UI convergence audit (ADEV-824), each following iOS's
 * BoardColumnView / BoardColumnGeometry / DoneSinceMenu.
 *
 * DS34 five abreast, DS35 the card's leading inset, B1 no dividers or outline, B2 no card min height
 * or press scale, B3 the headline title, B5 no blurb on Done, B7 the Done-since chevron and check,
 * B10 the windowed gap from the token, B12 the empty column centred, flat and hidden under a drag.
 */
import React from "react"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/i18n/client", () => ({
  useTranslations: () => ({ t: (key: string) => key, locale: "en" }),
}))
vi.mock("@/components/add-task-input", () => ({
  AddTaskInput: () => <div data-testid="add-task-input" />,
}))
vi.mock("@/components/ui/astrid-empty-state", () => ({
  AstridEmptyState: ({ message, className }: { message?: string; className?: string }) => (
    <div data-testid="empty-state" className={className}>{message}</div>
  ),
}))

import { BoardColumn } from "@/components/board-column"
import { BoardDoneSincePicker } from "@/components/board-done-since-picker"
import { boardCardGap } from "@/lib/design/tokens"

const css = readFileSync(join(process.cwd(), "styles/components.css"), "utf8")
/** Every top-level block for exactly this selector, joined (a selector may have several). */
const rule = (selector: string) =>
  Array.from(
    css.matchAll(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`, "g")),
    match => match[1],
  ).join("\n")

const READY = { id: "ready", kind: "status", name: "Ready", description: "Ready to start" } as never
const DONE = { id: "virtual-done", kind: "done", name: "Done", description: "Complete — congrats!" } as never

function renderColumn(column = READY, extra: Record<string, unknown> = {}) {
  return render(
    <BoardColumn
      column={column}
      tasks={[]}
      renderCard={() => null}
      testId="column"
      headerTestId="header"
      onDrop={() => {}}
      quickAdd={{ listId: "l1", lists: [], onCreateTask: async () => null, testId: "quick-add" }}
      {...extra}
    />,
  )
}

describe("ADEV-838 B1: no column outline, header divider or add-field divider", () => {
  it("draws none of the three", () => {
    renderColumn()
    expect(screen.getByTestId("column").className).not.toMatch(/(^|\s)border(\s|$)/)
    expect(screen.getByTestId("header").className).not.toContain("border-b")
    expect(screen.getByTestId("quick-add").className).not.toContain("border-t")
  })
})

describe("ADEV-838 B3: the column title is iOS's headline in the primary ink", () => {
  it("reads the headline token, not a typed 14 semibold", () => {
    renderColumn()
    const title = screen.getByTestId("board-column-title")
    expect(title.className).toContain("theme-text-primary")
    expect(title.className).not.toContain("text-sm")
    expect(rule(".board-column-title")).toMatch(/font-size:\s*var\(--astrid-type-comfortable-headline-size\)/)
  })
})

describe("ADEV-838 B5: Done has no description", () => {
  it("hides Done's blurb and keeps every other column's", () => {
    const { unmount } = renderColumn(DONE)
    expect(screen.queryByText("Complete — congrats!")).toBeNull()
    expect(screen.queryByText("board.blurb.done")).toBeNull()
    unmount()
    renderColumn()
    expect(screen.getByText(/board\.blurb\.ready|Ready to start/)).toBeTruthy()
  })
})

describe("ADEV-838 B12: the empty column", () => {
  it("centres its message in the well", () => {
    renderColumn()
    expect(screen.getByTestId("empty-state").parentElement?.className).toContain("board-column-cards-empty")
    expect(rule(".board-column-cards-empty")).toMatch(/min-height:\s*100%/)
    expect(rule(".board-column-cards-empty > .board-column-empty")).toMatch(/flex:\s*1/)
  })

  it("draws the bubble with no shadow", () => {
    expect(rule(".board-column-empty .board-empty-bubble")).toMatch(/box-shadow:\s*none/)
  })

  it("hides the message while a card is dragged over the column, and brings it back after", () => {
    renderColumn()
    const column = screen.getByTestId("column")
    const message = screen.getByTestId("empty-state")
    fireEvent.dragEnter(column)
    expect(column.getAttribute("data-drag-target")).toBe("true")
    fireEvent.dragLeave(column)
    expect(column.hasAttribute("data-drag-target")).toBe(false)
    fireEvent.dragEnter(column)
    fireEvent.drop(column)
    expect(column.hasAttribute("data-drag-target")).toBe(false)
    // The same node throughout: unmounting it under the pointer lost Chromium's drop (e2e, Waiting).
    expect(screen.getByTestId("empty-state")).toBe(message)
    expect(rule(".board-column[data-drag-target] .board-column-empty")).toMatch(/opacity:\s*0/)
  })

  it("keeps the message mounted while targeted, so the drop still lands", () => {
    renderColumn()
    const column = screen.getByTestId("column")
    fireEvent.dragEnter(screen.getByTestId("empty-state"))
    expect(screen.getByTestId("empty-state")).toBeTruthy()
    expect(column.getAttribute("data-drag-target")).toBe("true")
  })

  it("is targeted by a phone's long-press drag, which fires no native drag events", () => {
    const { rerender } = renderColumn(READY, { isTouchDragTarget: true })
    expect(screen.getByTestId("column").getAttribute("data-drag-target")).toBe("true")
    rerender(
      <BoardColumn
        column={READY}
        tasks={[]}
        renderCard={() => null}
        testId="column"
        onDrop={() => {}}
        isTouchDragTarget={false}
      />,
    )
    expect(screen.getByTestId("column").hasAttribute("data-drag-target")).toBe(false)
  })
})

describe("ADEV-838 B7: the Done-since trigger", () => {
  it("shows a chevron and checks the current choice", () => {
    render(<BoardDoneSincePicker count={3} since={{ kind: "all_time" }} onChange={() => {}} />)
    const trigger = screen.getByTestId("board-done-since-trigger")
    expect(screen.getByTestId("board-done-since-chevron")).toBeTruthy()
    fireEvent.keyDown(trigger, { key: "Enter" })
    const current = screen.getAllByTestId("board-done-since-current")
    expect(current).toHaveLength(1)
    expect(screen.getByTestId("board-done-since-all_time").contains(current[0])).toBe(true)
  })

  it("tells assistive technology which choice is current", () => {
    render(<BoardDoneSincePicker count={3} since={{ kind: "all_time" }} onChange={() => {}} />)
    fireEvent.keyDown(screen.getByTestId("board-done-since-trigger"), { key: "Enter" })
    const allTime = screen.getByTestId("board-done-since-all_time")
    expect(allTime.getAttribute("role")).toBe("menuitemradio")
    expect(allTime.getAttribute("aria-checked")).toBe("true")
    const pickDate = screen.getByTestId("board-done-since-pick-date")
    expect(pickDate.getAttribute("role")).toBe("menuitemradio")
    expect(pickDate.getAttribute("aria-checked")).toBe("false")
  })
})

describe("ADEV-838 B2: a board card has no min height and no press scale", () => {
  it("overrides the row's min height and every :active scale", () => {
    expect(rule(".board-card")).toMatch(/min-height:\s*0/)
    expect(rule(".board-card:active")).toMatch(/transform:\s*none/)
    // ...after the touch rule's typed 0.95, so it wins at equal specificity.
    expect(css.lastIndexOf(".board-card:active")).toBeGreaterThan(css.indexOf("transform: scale(0.95)"))
  })
})

describe("ADEV-838 DS35: the card's leading inset is iOS's", () => {
  it("is what is left of the row's padding after the wall and the well, on touch", () => {
    expect(css).toMatch(
      /--board-card-leading-padding:\s*calc\(\s*var\(--row-padding-x\) - var\(--board-column-wall\) - var\(--board-column-body-padding-x\)\s*\)/,
    )
    expect(rule(".board-card")).toMatch(/padding-left:\s*var\(--board-card-leading-padding\)/)
    // The header's text column moves with it.
    expect(rule(".board-column-header-aligned")).toContain("var(--board-card-leading-padding)")
  })
})

describe("ADEV-838 DS34: never more than five columns abreast", () => {
  it("keeps a shared column at least a fifth of the row, less the gaps", () => {
    expect(rule(".board-column-shared")).toMatch(
      /min-width:\s*max\(var\(--board-column-min-width\),\s*calc\(\(100% - 4 \* var\(--board-column-gap\)\) \/ 5\)\)/,
    )
  })

  it("ADEV-867: re-vendors core's board without side walls and a 4px well padding (iOS ADEV-864)", () => {
    const tokens = readFileSync(join(process.cwd(), "packages/astrid-design/astrid-tokens.css"), "utf8")
    expect(tokens).toMatch(/--astrid-layout-comfortable-board-column-wall:\s*0(px)?\s*;/)
    expect(tokens).toMatch(/--astrid-layout-comfortable-board-column-body-padding-x:\s*4px/)
  })
})

describe("ADEV-1241: an iPad shows three columns", () => {
  it("keeps a shared column at least a third of the row, less the gaps, on touch at a tablet's width", () => {
    expect(css).toMatch(
      /@media \(pointer: coarse\) and \(min-width: 46\.5rem\)\s*\{\s*\.board-column-shared\s*\{\s*min-width:\s*max\(var\(--board-column-min-width\),\s*calc\(\(100% - 2 \* var\(--board-column-gap\)\) \/ 3\)\)/,
    )
  })
})

describe("ADEV-1266: two columns when the sidebar narrows the board", () => {
  it("halves the row, less the gap, when the board's scroller is under 52rem on touch", () => {
    expect(css).toMatch(/\.board-scroller\s*\{\s*container:\s*board-scroller \/ inline-size/)
    expect(css).toMatch(
      /@container board-scroller \(max-width: 52rem\)\s*\{\s*@media \(pointer: coarse\) and \(min-width: 46\.5rem\)\s*\{\s*\.board-column-shared\s*\{\s*min-width:\s*max\(var\(--board-column-min-width\),\s*calc\(\(100% - var\(--board-column-gap\)\) \/ 2\)\)/,
    )
  })
})

describe("ADEV-838 B10: the windowed column's gap is the token", () => {
  it("is board-card-gap at each density", () => {
    expect(boardCardGap(true)).toBe(6)
    expect(boardCardGap(false)).toBe(8)
    const source = readFileSync(join(process.cwd(), "components/board-column.tsx"), "utf8")
    expect(source).not.toMatch(/gap=\{8\}/)
  })
})
