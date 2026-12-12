/**
 * ADEV-850, audit B14: the board's leading control and header slot are the Mac's 17 + 8 with a
 * pointer and the comfortable 34 + 12 on touch, and the column header's slot and gap read the same
 * variables as the card, so the column titles stay on the card titles' line.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { designTokens } from '@/lib/design/tokens'

const css = readFileSync(join(process.cwd(), 'styles/components.css'), 'utf8')

const rule = (selector: string): string => {
  const start = css.indexOf(`${selector} {`)
  expect(start, `${selector} rule`).toBeGreaterThanOrEqual(0)
  return css.slice(start, css.indexOf('}', start))
}

describe('board compact header slot (ADEV-850, B14)', () => {
  it('has a compact leading control of 17 in the tokens', () => {
    expect(designTokens.size.compact['leading-control']).toBe(17)
  })

  it('defaults to compact with a pointer and comfortable on touch', () => {
    expect(css).toContain('--board-leading-control: var(--astrid-size-compact-leading-control);')
    expect(css).toContain('--board-leading-gap: var(--astrid-space-8);')
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)'))
    expect(coarse).toContain('--board-leading-control: var(--astrid-size-comfortable-leading-control);')
    expect(coarse).toContain('--board-leading-gap: var(--astrid-layout-comfortable-row-gap);')
  })

  it('sizes the header slot and gap from the same variables as the card', () => {
    expect(rule('.board-column-symbol-slot')).toContain('width: var(--board-leading-control)')
    expect(rule('.board-column-header-lead')).toContain('column-gap: var(--board-leading-gap)')
    expect(rule('.board-card .w-leading-control')).toContain('width: var(--board-leading-control)')
    expect(rule('.board-card.task-row.task-card > :first-child + *')).toContain(
      'margin-left: var(--board-leading-gap)',
    )
  })
})
