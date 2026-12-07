import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// ADEV-533 gave the flat gear and hourglass a theme-coloured patch to hide the frame's baked-in
// bar and clock. ADEV-604 replaced both with the frame's own 3D marker, drawn over the frame
// without it, so there is nothing to hide: no patch, no fixed colour, in any theme.
describe('ADEV-533 / ADEV-604: the moving marker is part of the picture, not a patch on it', () => {
  const css = readFileSync(join(process.cwd(), 'styles/components.css'), 'utf8')
  const rule = css.match(/\.empathy-marker \{[^}]*\}/)?.[0] ?? ''

  it('has no background or colour of its own', () => {
    expect(rule).toContain('position: absolute')
    expect(rule).not.toMatch(/background|color:/)
    expect(css).not.toContain('.board-empty-badge')
  })
})
