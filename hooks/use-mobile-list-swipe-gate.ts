export interface MobileListSwipeGateState {
  isMobile: boolean
  // `mobileView` is whatever the layout hook returns — typed loosely so this
  // gate works for any future mode (we only fire when it is exactly 'list').
  mobileView: string
  showMobileSidebar: boolean
  isBoardMode: boolean
}

/**
 * Swiping left on the list opens the task detail panel, which slides the list away.
 * With no task selected the panel is empty and the list is stranded shifted left
 * (ADEV-923), so only a selected task can be swiped to.
 */
export function shouldSwipeLeftToTask(
  state: MobileListSwipeGateState & { hasSelectedTask: boolean }
): boolean {
  return state.hasSelectedTask && shouldHandleMobileListSwipe(state)
}

/**
 * Decide whether the body-level horizontal swipe on the task manager should
 * fire mobile navigation (open sidebar on swipe-right, switch to task view
 * on swipe-left).
 *
 * Returns `false` when the board view is active because the board's column
 * carousel owns the horizontal gesture in that mode — letting the body
 * handler fire too would change the header out from under the user.
 */
/**
 * Swipe-right opens the sidebar from the list and from the board (ADEV-1228). The board's carousel
 * only hands a rightward swipe over when it is at its first column (`yieldAtScrollStart`), so a
 * swipe that reaches here is one the carousel could not use.
 */
export function shouldOpenSidebarOnSwipeRight(state: MobileListSwipeGateState): boolean {
  return shouldHandleMobileListSwipe({ ...state, isBoardMode: false })
}

export function shouldHandleMobileListSwipe(state: MobileListSwipeGateState): boolean {
  if (!state.isMobile) return false
  if (state.mobileView !== 'list') return false
  if (state.showMobileSidebar) return false
  if (state.isBoardMode) return false
  return true
}
