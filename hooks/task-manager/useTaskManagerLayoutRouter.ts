import { useMemo } from 'react'
import { useListChatAvailable } from '@/hooks/list-chat-available-context'
import { useBoardFitsBesideChat } from './useBoardFitsBesideChat'

/**
 * Which surface fills the main content column.
 * - `settings`  — the Settings panel (+ optional second pane on wide layouts)
 * - `mobileChat`— messages replace the task surface (1-column only)
 * - `content`   — the normal task list / board (MainContent)
 */
export type TaskManagerMainSurface = 'settings' | 'mobileChat' | 'content'

/**
 * Raw layout-relevant state TaskManagerView already holds. Booleans like
 * `hasUser` / `hasSelectedTask` are passed pre-derived so the router stays a
 * pure function of primitives and is trivially testable.
 */
export interface TaskManagerLayoutRouterInput {
  isMobile: boolean
  isBoardMode: boolean
  is1Column: boolean
  is2Column: boolean
  is3Column: boolean
  isSettingsActive: boolean
  isSettingsPaneClosing: boolean
  settingsSubPage: string | null
  isSearchActive: boolean
  activePanel: 'tasks' | 'chat'
  mobileView: 'list' | 'task' | 'chat'
  taskViewMode: 'list' | 'board'
  showHamburgerMenu: boolean
  hasUser: boolean
  hasSelectedTask: boolean
  isTaskPaneClosing: boolean
  isMobileTaskDetailClosing: boolean
  /** Every board column fits at its minimum beside the panel (ADEV-1174). Measured from the window when omitted. */
  boardFitsBesideChat?: boolean
}

/**
 * The resolved render decisions. Each flag maps 1:1 to a branch in
 * TaskManagerView's render so the view becomes "render what the router says".
 */
export interface TaskManagerLayoutDecisions {
  /** The open list has messages for this person; without them nothing offers any (ADEV-1341). */
  chatAvailable: boolean
  /** Sidebar is overlaid as an iOS-style drawer rather than docked. */
  isIOSDrawer: boolean
  /** Which surface fills the main content column. */
  mainSurface: TaskManagerMainSurface
  /** Settings shows its illustrated second pane (wide layouts). */
  showSettingsSecondPane: boolean
  /** The inline chat column on the right (2/3-column, non-settings) — beside the board too (AWTD-1178). */
  showDesktopChatPanel: boolean
  /** Floating settings detail pane on the right (desktop). */
  showDesktopSettingsDetailPane: boolean
  /** Floating task detail pane on the right (desktop). */
  showDesktopTaskPane: boolean
  /**
   * The same task details as a callout beside the tapped card, on a 2/3-column
   * board (AITD-679). A card never expands in place.
   */
  showBoardTaskCallout: boolean
  /** Full-screen settings detail pane (mobile). */
  showMobileSettingsDetailPane: boolean
  /** Full-screen task detail pane (mobile). */
  showMobileTaskPane: boolean
}

/**
 * Resolves TaskManagerView's render matrix (isMobile × isBoardMode ×
 * selectedTask × settingsSubPage × isSearchActive × mobileView × activePanel ×
 * column-count) into a flat set of decisions. Extracted from the 390-line
 * conditional slab in TaskManagerView.tsx (Stage 19) with no behavior change —
 * each decision reproduces the exact condition it replaced.
 */
export function useTaskManagerLayoutRouter(
  input: TaskManagerLayoutRouterInput
): TaskManagerLayoutDecisions {
  const {
    isMobile,
    isBoardMode,
    is1Column,
    is2Column,
    is3Column,
    isSettingsActive,
    isSettingsPaneClosing,
    settingsSubPage,
    isSearchActive,
    activePanel,
    mobileView,
    taskViewMode,
    showHamburgerMenu,
    hasUser,
    hasSelectedTask,
    isTaskPaneClosing,
    isMobileTaskDetailClosing,
    boardFitsBesideChat: boardFitsOverride,
  } = input
  // Measured here so the view stays as small as it is; a test passes it in.
  const measuredBoardFits = useBoardFitsBesideChat()
  const boardFitsBesideChat = boardFitsOverride ?? measuredBoardFits

  const chatAvailable = useListChatAvailable()

  return useMemo(() => {
    // The board takes the phone's drawer-and-swap layout only ON the phone.
    // On 2/3-column it keeps the desktop frame, as on Mac (AWTD-1178).
    const isIOSDrawer = showHamburgerMenu || (isMobile && isBoardMode)

    const mainSurface: TaskManagerMainSurface = isSettingsActive
      ? 'settings'
      : activePanel === 'chat' && chatAvailable && isMobile && !isSearchActive
        ? 'mobileChat'
        : 'content'

    return {
      chatAvailable,
      isIOSDrawer,
      mainSurface,
      showSettingsSecondPane: isSettingsActive && (is3Column || is2Column),
      showDesktopChatPanel:
        chatAvailable && (is3Column || is2Column) && hasUser && !isSettingsActive && (!isBoardMode || boardFitsBesideChat),
      showDesktopSettingsDetailPane:
        !is1Column && (Boolean(settingsSubPage) || isSettingsPaneClosing) && isSettingsActive,
      showDesktopTaskPane:
        !is1Column &&
        !isBoardMode &&
        hasSelectedTask &&
        hasUser &&
        (!isSettingsActive || isTaskPaneClosing),
      showBoardTaskCallout:
        !is1Column &&
        isBoardMode &&
        hasSelectedTask &&
        hasUser &&
        (!isSettingsActive || isTaskPaneClosing),
      showMobileSettingsDetailPane: isMobile && Boolean(settingsSubPage) && isSettingsActive,
      // On the board too: a phone card opens details exactly as a row does
      // (AWTD-1653, core DS30). Hiding this pane in board mode dates from when
      // cards expanded in place, and left the phone tap with nothing to show.
      showMobileTaskPane:
        isMobile &&
        !isSettingsActive &&
        hasSelectedTask &&
        hasUser &&
        (mobileView === 'task' || isMobileTaskDetailClosing),
    }
  }, [
    isMobile,
    isBoardMode,
    is1Column,
    is2Column,
    is3Column,
    isSettingsActive,
    isSettingsPaneClosing,
    settingsSubPage,
    isSearchActive,
    activePanel,
    mobileView,
    taskViewMode,
    showHamburgerMenu,
    hasUser,
    hasSelectedTask,
    isTaskPaneClosing,
    isMobileTaskDetailClosing,
    boardFitsBesideChat,
    chatAvailable,
  ])
}
