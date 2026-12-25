import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

// ADEV-1248: the comfortable (touch) board drew every column's well in --theme-bg-secondary, which is
// near-white on ocean, so the cyan columns showed a white board. iOS draws the cards straight on the cyan.
describe('ADEV-1248: ocean board columns keep the cyan, as the iOS app does', () => {
  it('leaves the column well unfilled on ocean', () => {
    const css = read('styles/themes/ocean-theme.css')
    expect(css).toMatch(/\.ocean \.board-column \.board-column-body \{[^}]*background-color: transparent/)
  })
})
