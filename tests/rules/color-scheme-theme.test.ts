import { readFileSync } from "fs"
import { join } from "path"
import { describe, expect, it } from "vitest"

// ADEV-1125: the on-screen keyboard, native date fields, selects and scrollbars follow the
// page's color-scheme, so each theme class must declare it (dark for dark, light otherwise).
describe("ADEV-1125 theme color-scheme", () => {
  const cases: Array<[string, string]> = [
    ["dark", "dark"],
    ["light", "light"],
    ["ocean", "light"],
  ]
  it.each(cases)("%s theme declares color-scheme: %s", (theme, scheme) => {
    const css = readFileSync(join(process.cwd(), "styles/themes", `${theme}-theme.css`), "utf8")
    const block = css.match(new RegExp(`^\\.${theme}\\s*\\{([^}]*)\\}`, "m"))
    expect(block?.[1]).toMatch(new RegExp(`color-scheme:\\s*${scheme}\\s*;`))
  })
})
