import { describe, it, expect } from 'vitest'
import {
  computeTaskPaneLeftOffset,
  TASK_PANE_GAP,
  TASK_PANE_LEFT_NUDGE,
  TASK_PANE_MAX_WIDTH,
  TASK_PANE_MIN_WIDTH,
  TASK_PANE_RIGHT_INSET,
  taskDetailsWidth,
} from '@/components/TaskManager/task-pane-position'

describe('computeTaskPaneLeftOffset', () => {
  const SIDEBAR = 200
  const MAIN = 600

  it('2-column: panel sits after main content only (sidebar is a hamburger overlay)', () => {
    expect(
      computeTaskPaneLeftOffset(SIDEBAR, MAIN, { is2Column: true, is3Column: false, showHamburgerMenu: false }),
    ).toBe(MAIN + TASK_PANE_GAP)
  })

  it('3-column: panel sits after sidebar + main content', () => {
    expect(
      computeTaskPaneLeftOffset(SIDEBAR, MAIN, { is2Column: false, is3Column: true, showHamburgerMenu: false }),
    ).toBe(SIDEBAR + MAIN + TASK_PANE_GAP)
  })

  it('fallback with hamburger menu: after main content only', () => {
    expect(
      computeTaskPaneLeftOffset(SIDEBAR, MAIN, { is2Column: false, is3Column: false, showHamburgerMenu: true }),
    ).toBe(MAIN + TASK_PANE_GAP)
  })

  it('fallback without hamburger menu: after sidebar + main content', () => {
    expect(
      computeTaskPaneLeftOffset(SIDEBAR, MAIN, { is2Column: false, is3Column: false, showHamburgerMenu: false }),
    ).toBe(SIDEBAR + MAIN + TASK_PANE_GAP)
  })
})

/**
 * AWTD-1205: the detail pane must always be on screen.
 *
 * The pane is `position: fixed` with `min-width: 350px`, rendered at
 * `left: offset - 18; right: 10; width: auto`. `width: auto` would shrink it to
 * fit, but `min-width` overrules that — so once the offset grows past the point
 * where 350px still fits, the pane simply extends past the right edge and the
 * part you need is not on screen.
 *
 * It grows when the messages panel is hidden: the main content expands into the
 * space it vacated, and the offset is sidebar + main + gap.
 */
describe('computeTaskPaneLeftOffset keeps the pane on screen (AWTD-1205)', () => {
  const layout3 = { is2Column: false, is3Column: true, showHamburgerMenu: false }

  it('is unchanged when the pane already fits', () => {
    // 200 + 600 + 20 = 820, and 820 - 18 + 350 = 1152 <= 1400 - 10.
    expect(computeTaskPaneLeftOffset(200, 600, layout3, 1400)).toBe(820)
  })

  it('ADEV-1281: with messages hidden, the pane is as wide as with messages showing', () => {
    const paneWidth = (offset: number) => 1200 - TASK_PANE_RIGHT_INSET - (offset - TASK_PANE_LEFT_NUDGE)
    // Showing: the list and the messages split the 1000px the sidebar leaves.
    const showing = paneWidth(computeTaskPaneLeftOffset(200, 500, layout3, 1200))
    // Hidden: the list takes all of it, so the ideal offset is far right.
    const hidden = paneWidth(computeTaskPaneLeftOffset(200, 1000, layout3, 1200))
    expect(showing).toBe(488)
    expect(hidden).toBe(showing)
    expect(taskDetailsWidth(1200, 200)).toBe(showing)
  })

  it('ADEV-1281: the width counts the iPad gutter and stays between the panel limits', () => {
    // iPad landscape: 1180 with a 320 sidebar, the list 16px short of its half.
    const showing = computeTaskPaneLeftOffset(320, 430 - 16, layout3, 1180, 16)
    expect(1180 - TASK_PANE_RIGHT_INSET - (showing - TASK_PANE_LEFT_NUDGE)).toBe(taskDetailsWidth(1180, 320, 16))
    expect(taskDetailsWidth(2560, 240)).toBe(TASK_PANE_MAX_WIDTH)
    expect(taskDetailsWidth(700, 0)).toBe(TASK_PANE_MIN_WIDTH)
  })

  it('never returns a negative offset, however narrow the viewport', () => {
    expect(computeTaskPaneLeftOffset(200, 900, layout3, 300)).toBe(0)
  })

  it('leaves every layout alone when no viewport is given', () => {
    // The caller measures the window; without that reading there is nothing to
    // clamp against, and guessing one would move the pane on a server render.
    expect(computeTaskPaneLeftOffset(200, 900, layout3)).toBe(200 + 900 + TASK_PANE_GAP)
    expect(computeTaskPaneLeftOffset(200, 900, { ...layout3, is3Column: false, is2Column: true })).toBe(900 + TASK_PANE_GAP)
  })

  it('clamps the 2-column layout too — the pane is the same fixed box there', () => {
    expect(computeTaskPaneLeftOffset(0, 1100, { is2Column: true, is3Column: false, showHamburgerMenu: false }, 1200))
      .toBe(1200 - TASK_PANE_RIGHT_INSET - taskDetailsWidth(1200, 0) + TASK_PANE_LEFT_NUDGE)
  })
})
