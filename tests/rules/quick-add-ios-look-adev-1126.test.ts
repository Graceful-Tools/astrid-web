import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

// ADEV-1126: quick add follows the apps: white field in ocean, no focus ring on touch, a round bold add button.
const quickAdd = readFileSync("components/quick-add.tsx", "utf8")
const css = readFileSync("styles/components.css", "utf8")

describe("quick add looks like the apps (ADEV-1126)", () => {
  it("draws the ocean field white", () => {
    expect(css).toMatch(/\.ocean \.quick-add-field[\s\S]*?background-color: rgb\(var\(--astrid-surface\)\)/)
  })
  it("keeps the focus ring for hover-capable (hardware keyboard) devices only", () => {
    expect(quickAdd).not.toMatch(/[\s"]focus:ring-2/)
    expect(quickAdd).toContain("[@media(hover:hover)]:focus:ring-2")
  })
  it("draws the add button as a circle with a bold plus", () => {
    expect(quickAdd).toContain("h-9 rounded-full bg-brand")
    expect(quickAdd).toContain("strokeWidth={3}")
  })
})
