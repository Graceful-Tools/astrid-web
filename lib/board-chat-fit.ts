/**
 * Whether the message panel may sit beside a board (ADEV-1174). The Mac app shows its chat
 * column only when every board column still fits at its minimum width beside it
 * (`MacLayout.showsChatColumn`); otherwise the board gets the room. Web copies that rule here:
 * astrid-core holds no answer for it yet.
 */

/** The docked sidebar's width: `--sidebar-width` in styles/components.css. */
export const BOARD_SIDEBAR_WIDTH = 320
/** The message pane beside a board: DesktopChatPane's `w-80`. */
export const BOARD_CHAT_PANE_WIDTH = 320
/** The compact board tokens, `--astrid-layout-compact-board-column-min-width` / `-gap`. */
export const BOARD_COLUMN_MIN_WIDTH = 250
export const BOARD_COLUMN_GAP = 12

export interface BoardChatFitInput {
  viewportWidth: number
  columnCount: number
  sidebarCollapsed?: boolean
  columnMinWidth?: number
  columnGap?: number
}

export function boardFitsBesideChat({
  viewportWidth,
  columnCount,
  sidebarCollapsed = false,
  columnMinWidth = BOARD_COLUMN_MIN_WIDTH,
  columnGap = BOARD_COLUMN_GAP,
}: BoardChatFitInput): boolean {
  const columns = Math.max(columnCount, 1)
  const boardNeeds = columns * columnMinWidth + (columns - 1) * columnGap
  const sidebar = sidebarCollapsed ? 0 : BOARD_SIDEBAR_WIDTH
  return viewportWidth - sidebar - BOARD_CHAT_PANE_WIDTH >= boardNeeds
}
