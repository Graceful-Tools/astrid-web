/**
 * Whether the message panel may sit beside a board (ADEV-1174). The Mac app shows its chat
 * column only when every board column still fits at its minimum width beside it
 * (`MacLayout.showsChatColumn`); otherwise the board gets the room. Web copies that rule here:
 * astrid-core holds no answer for it yet.
 */

/** The docked sidebar's width on touch: `--sidebar-width` in styles/components.css. */
export const BOARD_SIDEBAR_WIDTH = 320
/** And with a mouse, the Mac's: `--astrid-layout-compact-sidebar-min-width` (ADEV-1158). */
export const BOARD_SIDEBAR_WIDTH_WITH_A_MOUSE = 240
/** The message pane beside a board: DesktopChatPane's `w-80`. */
export const BOARD_CHAT_PANE_WIDTH = 320
/** The compact board tokens, `--astrid-layout-compact-board-column-min-width` / `-gap`. */
export const BOARD_COLUMN_MIN_WIDTH = 250
export const BOARD_COLUMN_GAP = 12

export interface BoardChatFitInput {
  viewportWidth: number
  columnCount: number
  sidebarCollapsed?: boolean
  sidebarWidth?: number
  columnMinWidth?: number
  columnGap?: number
}

export function boardFitsBesideChat({
  viewportWidth,
  columnCount,
  sidebarCollapsed = false,
  sidebarWidth = BOARD_SIDEBAR_WIDTH,
  columnMinWidth = BOARD_COLUMN_MIN_WIDTH,
  columnGap = BOARD_COLUMN_GAP,
}: BoardChatFitInput): boolean {
  const columns = Math.max(columnCount, 1)
  const boardNeeds = columns * columnMinWidth + (columns - 1) * columnGap
  const sidebar = sidebarCollapsed ? 0 : sidebarWidth
  return viewportWidth - sidebar - BOARD_CHAT_PANE_WIDTH >= boardNeeds
}
