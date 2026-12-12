/**
 * ADEV-497: the web board header carries iOS's own state symbols, and the add field's control
 * starts where the cards' controls start.
 *
 * ADEV-500 drew stand-in glyphs because its runner could not read astrid-ios. The drawing is now
 * astrid-core's `design/assets/board-state/` (ADEV-511, ADEV-512), vendored into
 * packages/astrid-rules/board-state/ with each re-pin, so a change on any side shows up here.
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

const SYMBOLS: BoardColumnSymbolName[] = ["ideas", "ready", "doing", "waiting", "results", "testing", "done"]

/**
 * ADEV-512: the shared drawing, vendored from astrid-core `design/assets/board-state/` at the pinned
 * revision (scripts/build-astrid-rules.sh). The component inlines it; this holds the two together.
 */
function shared(name: BoardColumnSymbolName) {
  const text = readFileSync(join(process.cwd(), `packages/astrid-rules/board-state/board-state-${name}.svg`), "utf8")
  const svg = new DOMParser().parseFromString(text, "image/svg+xml").documentElement
  return {
    paths: Array.from(svg.querySelectorAll("path")).map((p) => p.getAttribute("d")),
    circles: Array.from(svg.querySelectorAll("circle")).map((c) =>
      [c.getAttribute("cx"), c.getAttribute("cy"), c.getAttribute("r")].join(","),
    ),
    rects: Array.from(svg.querySelectorAll("rect")).map((r) =>
      [r.getAttribute("x"), r.getAttribute("y"), r.getAttribute("width"), r.getAttribute("height"), r.getAttribute("rx")].join(","),
    ),
    strokeWidth: svg.getAttribute("stroke-width"),
  }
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

/**
 * What web draws over the shared art (DS40: the accents are each client's, not the art's): the
 * bulb's filament highlight, and the sand settled in the hourglass's lower bulb.
 */
const WEB_ACCENTS: Partial<Record<BoardColumnSymbolName, string[]>> = {
  ideas: ["M12 7.5a2.5 2.5 0 0 0-2.5 2.5"],
  waiting: ["M9.5 19.5h5"],
}

describe("board header symbols are the shared art (ADEV-497, ADEV-512)", () => {
  it.each(SYMBOLS)("%s draws core's board-state art, at its stroke, plus web's accents", (name) => {
    const { paths, circles, rects, strokeWidth } = drawn(name)
    const art = shared(name)
    expect(paths).toEqual([...art.paths, ...(WEB_ACCENTS[name] ?? [])])
    expect(circles).toEqual(art.circles)
    expect(rects).toEqual(art.rects)
    expect(strokeWidth).toBe(art.strokeWidth)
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
    // The card's leading padding, trimmed on touch since ADEV-838 (DS35).
    expect(control).toMatch(/padding-left:\s*var\(--board-card-leading-padding\)/)
    // ...which overrides the themes' quick-add border only because components.css loads after them.
    const layout = readFileSync(join(process.cwd(), "app/[locale]/layout.tsx"), "utf8")
    expect(layout.indexOf("styles/components.css")).toBeGreaterThan(layout.indexOf("styles/themes/ocean-theme.css"))
  })

  it("gives the wall a unit, so calc() can add it to lengths in compact", () => {
    const css = readFileSync(join(process.cwd(), "styles/components.css"), "utf8")
    expect(css).not.toMatch(/--board-column-wall:\s*0\s*;/)
  })
})
