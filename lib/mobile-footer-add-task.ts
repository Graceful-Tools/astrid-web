/**
 * Whether the fixed mobile "Add a task..." footer shows. A board (task board or
 * an open project board) has its own per-column quick add, so the footer would
 * only float over it (ADEV-925).
 */
export function showMobileFooterAddTask(state: {
  isMobile: boolean
  mobileView: string
  isSettingsActive: boolean
  isChatActive: boolean
  isBoardMode: boolean
  showMobileSidebar: boolean
}): boolean {
  return (
    state.isMobile &&
    state.mobileView === 'list' &&
    !state.isSettingsActive &&
    !state.isChatActive &&
    !state.isBoardMode &&
    !state.showMobileSidebar
  )
}
