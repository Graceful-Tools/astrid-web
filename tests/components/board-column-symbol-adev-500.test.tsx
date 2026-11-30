/**
 * ADEV-500 / ADEV-497: a board column's header leads with its state's symbol, as on iOS and Mac.
 */
import React from "react"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { BoardColumnSymbol, GEAR_TURN_MS, gearAnimationDelayMs } from "@/components/board-column-symbol"
import { boardColumnSymbol } from "@/lib/board-column-symbol"

describe("boardColumnSymbol (ADEV-500)", () => {
  it("picks inbox and done by kind, the roles by id, and gives a custom column none", () => {
    expect(boardColumnSymbol({ id: "virtual-inbox", kind: "inbox" })).toBe("ideas")
    expect(boardColumnSymbol({ id: "virtual-done", kind: "done" })).toBe("done")
    expect(boardColumnSymbol({ id: "ready", kind: "status" })).toBe("ready")
    expect(boardColumnSymbol({ id: "doing", kind: "status" })).toBe("doing")
    expect(boardColumnSymbol({ id: "waiting", kind: "status" })).toBe("waiting")
    expect(boardColumnSymbol({ id: "results", kind: "status" })).toBe("results")
    expect(boardColumnSymbol({ id: "my-column", kind: "status" })).toBeNull()
  })
})

describe("BoardColumnSymbol (ADEV-500)", () => {
  it("is decorative line art in the muted ink", () => {
    render(<BoardColumnSymbol name="ready" />)
    const svg = screen.getByTestId("board-column-symbol")
    expect(svg.getAttribute("aria-hidden")).toBe("true")
    expect(svg.getAttribute("data-symbol")).toBe("ready")
  })

  it("turns only the gear, phased from the clock", () => {
    render(<BoardColumnSymbol name="doing" />)
    expect(screen.getByTestId("board-column-symbol").getAttribute("class")).toContain("board-symbol-gear")
    expect(gearAnimationDelayMs(0)).toBeCloseTo(0)
    expect(gearAnimationDelayMs(GEAR_TURN_MS + 1500)).toBe(-1500)
  })

  it("stands still under reduced motion and aligns to the cards' tokens", () => {
    const css = readFileSync(join(process.cwd(), "styles/components.css"), "utf8")
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*:root :not\(\.animate-spin\)[\s\S]*?animation: none !important/)
    expect(css).toContain("--board-card-padding-x")
    expect(css).toContain("--board-column-body-padding-x")
  })
})
