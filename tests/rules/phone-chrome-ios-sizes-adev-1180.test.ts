import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

// ADEV-1180: phone web's header, add bar, rows and empty list at the iPhone app's sizes, measured
// from the parity check's pictures (astrid-ios, npm run parity:check).
const quickAdd = readFileSync("components/quick-add.tsx", "utf8")
const css = readFileSync("styles/components.css", "utf8")
const touch = css.slice(css.indexOf("@media (pointer: coarse) {\n  :root {"))

/** The declarations of the rule that starts exactly with `selector {`. */
function rule(selector: string): string {
  const start = css.indexOf(`\n${selector} {`)
  if (start < 0) throw new Error(`no rule for ${selector}`)
  return css.slice(start, css.indexOf("\n}", start))
}

describe("phone web is drawn at the iPhone app's sizes (ADEV-1180)", () => {
  it("draws the floating header 48 tall: 44 controls and 2 each side", () => {
    expect(rule(".app-header-mobile-floating")).toContain("padding-block: var(--astrid-space-2);")
  })

  it("rests the add bar on the safe area, with no gap of its own", () => {
    // Or on the iPad keyboard, which only an iPad window publishes (ADEV-1276).
    expect(quickAdd).toContain("bottom: 'max(env(safe-area-inset-bottom, 0px), var(--keyboard-inset, 0px))'")
  })

  // At exactly 50% a row's edge showed beside the bar on a 2.75x phone (surface-matrix's add bar test).
  it("starts the cover behind the add bar above the bar's middle", () => {
    expect(rule(".quick-add-dock::before")).toContain("top: calc(50% - var(--astrid-space-2));")
  })

  it("draws the + grey while there is nothing to add", () => {
    expect(quickAdd).toContain("quick-add-submit ")
    expect(rule(".quick-add-submit:disabled")).toContain("var(--theme-text-muted)")
  })

  it("keeps a long placeholder on one line", () => {
    expect(rule(".quick-add-field:placeholder-shown")).toContain("white-space: nowrap;")
  })

  it("points the empty list's tail from the bubble's middle", () => {
    expect(rule(".empty-state-bubble > .speech-bubble-tail")).toContain("top: 50%;")
  })

  it("reads the row's and the bubble's touch sizes from the tokens", () => {
    expect(touch).toContain("--row-title-leading: 1.2;")
    expect(touch).toContain("--row-due-size: var(--astrid-type-comfortable-row-meta-size);")
    expect(touch).toContain("--empty-message-size: var(--astrid-type-comfortable-headline-size);")
  })

  it("paints the areas outside the app with the theme's page colour", () => {
    expect(rule("body:has(.app-container)")).toContain("var(--theme-bg-primary)")
  })
})
