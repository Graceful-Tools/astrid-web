import { isIPadDevice } from "@/lib/layout-detection"

/**
 * Pure geometry for the inline task panel's left offset, extracted from
 * TaskManagerView's resize effect (god-file extraction, Stage pattern).
 *
 * The DOM reads (getBoundingClientRect) stay in the component; this is just the
 * layout math, so it can be reasoned about and unit-tested in isolation.
 */
export interface TaskPaneLayout {
  is2Column: boolean
  is3Column: boolean
  showHamburgerMenu: boolean
}

/** Gap (px) between the main content and the inline task panel. */
export const TASK_PANE_GAP = 20

/**
 * `.task-panel-desktop`'s own `min-width: var(--task-panel-min-width)`
 * (styles/components.css). Duplicated here because the clamp below has to know
 * it: change one and change the other.
 */
export const TASK_PANE_MIN_WIDTH = 350

/** Its `max-width: var(--task-panel-max-width)`, duplicated for the same reason. */
export const TASK_PANE_MAX_WIDTH = 500

/** The render site applies `left: offset - 18`. */
export const TASK_PANE_LEFT_NUDGE = 18

/** ...and pins the panel's right edge this far from the viewport's. */
export const TASK_PANE_RIGHT_INSET = 10

/** The messages column's `min-w-pane-min` (`--pane-min-width`) beside a list. */
const MESSAGES_MIN_WIDTH = 280

/** The gap MainContent leaves to the right of the list column on an iPad. */
export const LIST_COLUMN_IPAD_GUTTER = 16

export function listColumnGutter(): number {
  return isIPadDevice() ? LIST_COLUMN_IPAD_GUTTER : 0
}

/**
 * How wide task details are, in every view (ADEV-1281): the list with or without messages, a
 * board, a project. It is the width they have over the messages column beside a list, which
 * takes half of what the sidebar leaves; so hiding messages or opening a board does not change it.
 *
 * `columnLeft` is where the centre column starts: the sidebar's right edge, or 0 without one.
 */
export function taskDetailsWidth(viewportWidth: number, columnLeft: number, gutter = 0): number {
  const messages = Math.max((viewportWidth - Math.max(0, columnLeft)) / 2, MESSAGES_MIN_WIDTH)
  const overMessages = messages + gutter - (TASK_PANE_GAP - TASK_PANE_LEFT_NUDGE) - TASK_PANE_RIGHT_INSET
  return Math.min(Math.max(overMessages, TASK_PANE_MIN_WIDTH), TASK_PANE_MAX_WIDTH)
}

/**
 * Compute the task panel's left offset given the measured sidebar / main-content
 * widths and the current layout:
 * - 2-column: sidebar is a hamburger overlay → panel sits after main content.
 * - 3-column: panel sits after the visible sidebar + main content.
 * - otherwise: fall back to the hamburger flag.
 *
 * `viewportWidth` keeps the panel ON SCREEN (AWTD-1205). The panel is
 * `position: fixed`, rendered as `left: offset - 18; right: 10; width: auto` —
 * and `width: auto` would shrink it to fit, except `min-width: 350px`
 * overrules that. So past the point where 350px still fits, the panel does not
 * narrow: it extends past the right edge, and the detail you opened is simply
 * not on screen. That is what hiding the messages panel does — the main content
 * expands into the space it vacated, and this offset grows with it. The clamp
 * leaves room for `taskDetailsWidth`, so the panel does not narrow either
 * (ADEV-1281); `gutter` is that function's.
 *
 * Omitting `viewportWidth` leaves every answer exactly as it was. The caller
 * measures the window, and there is nothing to clamp against without that
 * reading; inventing one would move the panel during a server render.
 */
export function computeTaskPaneLeftOffset(
  sidebarWidth: number,
  mainWidth: number,
  layout: TaskPaneLayout,
  viewportWidth?: number,
  gutter = 0,
): number {
  const columnLeft = !layout.is2Column && (layout.is3Column || !layout.showHamburgerMenu) ? sidebarWidth : 0
  const ideal = columnLeft + mainWidth + TASK_PANE_GAP

  if (!viewportWidth || viewportWidth <= 0) return ideal

  // The furthest right the panel can start and still be its full width.
  const width = taskDetailsWidth(viewportWidth, columnLeft, gutter)
  const maxLeft = viewportWidth - TASK_PANE_RIGHT_INSET - width + TASK_PANE_LEFT_NUDGE
  // A viewport narrower than the panel's minimum cannot satisfy both; pin it to
  // the left edge, where at least the panel is reachable.
  return Math.max(0, Math.min(ideal, maxLeft))
}

/**
 * The offset from the main column's own rect — ADEV-288. `mainRect.left` is
 * whatever sits to the column's left: the open sidebar, the collapsed rail, or
 * nothing. Measuring the sidebar instead missed the rail, which has no ref, and
 * the pane opened at `left: 0` over the list.
 */
export function taskPaneLeftOffsetFromMainRect(
  mainRect: { left: number; width: number },
  layout: TaskPaneLayout,
  viewportWidth?: number,
  gutter = 0,
): number {
  return computeTaskPaneLeftOffset(Math.max(0, mainRect.left), mainRect.width, layout, viewportWidth, gutter)
}
