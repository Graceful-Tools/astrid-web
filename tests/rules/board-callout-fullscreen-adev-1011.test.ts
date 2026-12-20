/**
 * ADEV-1011: the full-screen button did nothing on a board card's details.
 * The callout's expanded wrapper had `height: auto`, but the expanded panel is
 * absolute inside it, so the wrapper collapsed to zero height.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const css = readFileSync(join(process.cwd(), 'styles', 'components.css'), 'utf8')

describe('board callout full screen (ADEV-1011)', () => {
  it('fills the viewport instead of collapsing to its (absolute) content', () => {
    const selector = '.task-panel-desktop.task-panel-callout:has([data-fullscreen="true"])'
    const start = css.indexOf(selector + ' {')
    expect(start).toBeGreaterThan(-1)
    const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start))
    expect(body).not.toMatch(/height:\s*auto/)
    expect(body).toMatch(/height:\s*100%\s*!important/)
    expect(body).toMatch(/bottom:\s*0\s*!important/)
  })
})
