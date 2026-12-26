/**
 * ADEV-1128: the board column in a wide window with a mouse follows the Mac app. The description is
 * a tooltip on the column's title instead of a line under it, and an empty column's speech bubble
 * keeps enough of a 250-wide column that its words do not break one per line.
 */
import React from "react"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import postcss, { type AtRule, type Rule } from "postcss"
import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { BoardColumn } from "@/components/board-column"

vi.mock("@/lib/i18n/client", () => ({ useTranslations: () => ({ t: (key: string) => key }) }))

const css = postcss.parse(readFileSync(join(process.cwd(), "styles/components.css"), "utf8"))
const WIDE_WITH_A_MOUSE = "(min-width: 1100px) (pointer: fine)"

/** Every value `prop` takes for `selector`, by the media queries it sits in ("" is everywhere). */
function valuesOf(selector: string, prop: string): Record<string, string> {
  const found: Record<string, string> = {}
  css.walkRules(rule => {
    if (!rule.selectors.includes(selector)) return
    const media: string[] = []
    for (let node = (rule as Rule).parent; node && node.type !== "root"; node = node.parent as typeof node) {
      if (node.type === "atrule" && (node as AtRule).name === "media") media.unshift((node as AtRule).params)
    }
    rule.walkDecls(prop, decl => { found[media.join(" ")] = decl.value })
  })
  return found
}

const column = (over: Record<string, unknown>) =>
  ({ id: "custom", kind: "status", name: "Review", description: "Someone else reads it", ...over }) as never

function renderColumn(over: Record<string, unknown> = {}) {
  render(<BoardColumn column={column(over)} tasks={[]} renderCard={() => null} onDrop={() => {}} />)
}

describe("ADEV-1128: a column's description on desktop", () => {
  it("is the title's tooltip", () => {
    renderColumn()
    expect(screen.getByTestId("board-column-title").getAttribute("title")).toBe("Someone else reads it")
  })

  it("gives a column without one no empty tooltip", () => {
    renderColumn({ description: null })
    expect(screen.getByTestId("board-column-title").hasAttribute("title")).toBe(false)
  })

  it("leaves the line under the title only where the iPhone and iPad apps draw it", () => {
    renderColumn()
    const line = screen.getByText("Someone else reads it")
    expect(line).toHaveClass("board-column-blurb", "mt-1", "line-clamp-2")
    expect(valuesOf(".board-column-blurb", "display")).toEqual({ [WIDE_WITH_A_MOUSE]: "none" })
  })

  it("gives every header the same one-line height, so a project board's row still lines up (ADEV-999)", () => {
    expect(Object.keys(valuesOf(".board-column-header", "height"))).toEqual([WIDE_WITH_A_MOUSE])
    expect(valuesOf(".board-column-header", "min-height")).toMatchObject({ [WIDE_WITH_A_MOUSE]: "0" })
  })
})

describe("ADEV-1128: an empty column's speech bubble", () => {
  it("spends no width on an inset the column's body already draws", () => {
    renderColumn()
    const empty = screen.getByTestId("empty-state")
    expect(empty.className).toContain("board-column-empty")
    expect(empty.className).toContain("px-0")
    expect(empty.className).not.toContain("px-4")
  })
})
