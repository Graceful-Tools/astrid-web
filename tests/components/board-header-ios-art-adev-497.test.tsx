/**
 * ADEV-497: the web board header carries iOS's own state symbols, and the add field's control
 * starts where the cards' controls start.
 *
 * ADEV-500 drew stand-in glyphs because its runner could not read astrid-ios. The paths below are
 * astrid-ios `Astrid App/Resources/BoardSymbols.xcassets/board-state-*.svg` at 30635df2: the
 * drawing is shared, so a change on one side shows up here.
 */
import React from "react"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { BoardColumnSymbol } from "@/components/board-column-symbol"
import type { BoardColumnSymbolName } from "@/lib/board-column-symbol"

vi.mock("@/components/add-task-input", () => ({
  AddTaskInput: () => <div data-testid="add-task-input" />,
}))

import { BoardColumnQuickAdd } from "@/components/board-column-quick-add"

const IOS_PATHS: Record<BoardColumnSymbolName, string[]> = {
  ideas: [
    "M9 17.5h6",
    "M10 20.5h4",
    "M12 3.5a6 6 0 0 0-3.6 10.8c.7.5 1.1 1.3 1.1 2.1v1.1h5v-1.1c0-.8.4-1.6 1.1-2.1A6 6 0 0 0 12 3.5z",
    "M12 7.5a2.5 2.5 0 0 0-2.5 2.5",
  ],
  ready: [],
  doing: [
    "M10.3 3.2h3.4l.5 2.3 1.6.7 2-1.3 2.4 2.4-1.3 2 .7 1.6 2.3.5v3.4l-2.3.5-.7 1.6 1.3 2-2.4 2.4-2-1.3-1.6.7-.5 2.3h-3.4l-.5-2.3-1.6-.7-2 1.3-2.4-2.4 1.3-2-.7-1.6-2.3-.5v-3.4l2.3-.5.7-1.6-1.3-2 2.4-2.4 2 1.3 1.6-.7z",
  ],
  waiting: [
    "M6.5 3h11",
    "M6.5 21h11",
    "M7.5 3v2.5c0 2.3 1.7 4.2 4.5 6.5 2.8-2.3 4.5-4.2 4.5-6.5V3",
    "M7.5 21v-2.5c0-2.3 1.7-4.2 4.5-6.5 2.8 2.3 4.5 4.2 4.5 6.5V21",
    "M9.5 19.5h5",
  ],
  results: [
    "M3 17.5 6 6.5l3 11",
    "M4.1 13.5h3.8",
    "M12 4v16",
    "M15 6.5h3.2a2.6 2.6 0 0 1 0 5.2H15z",
    "M15 11.7h3.7a2.9 2.9 0 0 1 0 5.8H15z",
  ],
  done: ["M4.5 12.5 9.5 17.5 19.5 6.5"],
}

function drawn(name: BoardColumnSymbolName) {
  const { unmount } = render(<BoardColumnSymbol name={name} />)
  const svg = screen.getByTestId("board-column-symbol")
  const paths = Array.from(svg.querySelectorAll("path")).map((p) => p.getAttribute("d"))
  const circles = Array.from(svg.querySelectorAll("circle")).map((c) =>
    [c.getAttribute("cx"), c.getAttribute("cy"), c.getAttribute("r")].join(","),
  )
  const rects = Array.from(svg.querySelectorAll("rect")).map((r) =>
    [r.getAttribute("x"), r.getAttribute("y"), r.getAttribute("width"), r.getAttribute("height"), r.getAttribute("rx")].join(","),
  )
  const strokeWidth = svg.querySelector("g")?.getAttribute("stroke-width")
  unmount()
  return { paths, circles, rects, strokeWidth }
}

describe("board header symbols are iOS's art (ADEV-497)", () => {
  it.each(Object.keys(IOS_PATHS) as BoardColumnSymbolName[])("%s draws iOS's paths at iOS's stroke", (name) => {
    const { paths, strokeWidth } = drawn(name)
    expect(paths).toEqual(IOS_PATHS[name])
    expect(strokeWidth).toBe("1.75")
  })

  it("draws iOS's traffic light for Ready and its hub for Doing", () => {
    expect(drawn("ready").rects).toEqual(["7.5,2.5,9,19,3"])
    expect(drawn("ready").circles).toEqual(["12,7,1.6", "12,12,1.6", "12,17,2.1"])
    expect(drawn("doing").circles).toEqual(["12,12,3"])
  })
})

describe("the board's add field lines up with the cards (ADEV-497)", () => {
  it("marks its bar so the stylesheet can place the control", () => {
    render(
      <BoardColumnQuickAdd
        listId="l1"
        lists={[]}
        column={{ id: "ready", kind: "status" } as never}
        onCreateTask={async () => null}
        testId="quick-add-bar"
      />,
    )
    expect(screen.getByTestId("quick-add-bar").className).toContain("board-column-quick-add")
  })

  it("derives the bar's inset and the control's start from the well and card tokens", () => {
    const css = readFileSync(join(process.cwd(), "styles/components.css"), "utf8")
    const bar = css.match(/\.board-column-quick-add\s*\{([^}]*)\}/)?.[1] ?? ""
    expect(bar).toMatch(/padding-inline:\s*calc\(\s*var\(--board-column-wall\)\s*\+\s*var\(--board-column-body-padding-x\)\s*\)/)
    const control = css.match(/\.board-column-quick-add \.quick-add\s*\{([^}]*)\}/)?.[1] ?? ""
    // The surface keeps one border, as wide as the card's, and then the card's padding.
    expect(control).toMatch(/border-width:\s*var\(--hairline-width\)/)
    expect(control).toMatch(/padding-left:\s*var\(--board-card-padding-x\)/)
    // ...which overrides the themes' quick-add border only because components.css loads after them.
    const layout = readFileSync(join(process.cwd(), "app/[locale]/layout.tsx"), "utf8")
    expect(layout.indexOf("styles/components.css")).toBeGreaterThan(layout.indexOf("styles/themes/ocean-theme.css"))
  })

  it("gives the wall a unit, so calc() can add it to lengths in compact", () => {
    const css = readFileSync(join(process.cwd(), "styles/components.css"), "utf8")
    expect(css).not.toMatch(/--board-column-wall:\s*0\s*;/)
  })
})
