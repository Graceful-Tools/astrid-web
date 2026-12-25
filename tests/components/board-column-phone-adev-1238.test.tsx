/**
 * ADEV-1238: a phone's one column is the iPhone app's: no fill of its own, a card-coloured header and
 * add bar, and cards without an outline. The column marks itself; the stylesheet answers the mark.
 */
import React from "react"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import postcss from "postcss"
import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { BoardColumn } from "@/components/board-column"

vi.mock("@/lib/i18n/client", () => ({ useTranslations: () => ({ t: (key: string) => key }) }))

const css = postcss.parse(readFileSync(join(process.cwd(), "styles/components.css"), "utf8"))

function declOf(selector: string, prop: string): string | undefined {
  let value: string | undefined
  css.walkRules(rule => {
    if (rule.selectors.includes(selector)) rule.walkDecls(prop, decl => { value = decl.value })
  })
  return value
}

const column = { id: "inbox", kind: "inbox", name: "Inbox" } as never

describe("ADEV-1238: the phone's board column", () => {
  it("marks a one-column board so the stylesheet can draw it the iPhone's way", () => {
    render(<BoardColumn column={column} tasks={[]} renderCard={() => null} onDrop={() => {}} isOneColumn testId="col" />)
    expect(screen.getByTestId("col").getAttribute("data-one-column")).toBe("true")
  })

  it("leaves a desktop column unmarked", () => {
    render(<BoardColumn column={column} tasks={[]} renderCard={() => null} onDrop={() => {}} testId="col" />)
    expect(screen.getByTestId("col").hasAttribute("data-one-column")).toBe(false)
  })

  it("has no fill, a card-coloured header and add bar, and outline-free cards", () => {
    expect(declOf(".board-column[data-one-column]", "background-color")).toBe("transparent")
    expect(declOf(".board-column[data-one-column] .board-column-header", "background-color")).toContain("--astrid-surface")
    expect(declOf(".board-column[data-one-column] .board-column-quick-add", "background-color")).toContain("--astrid-surface")
    expect(declOf(".board-column[data-one-column] .board-card", "border-width")).toBe("0")
  })
})
