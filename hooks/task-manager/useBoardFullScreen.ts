"use client"

/**
 * Whether a board is shown full screen (ADEV-1009): core's `fullScreen` header control. Full
 * screen drops the messages pane that sits beside the board, so the board gets the width. See
 * persisted-flag-store.ts.
 */

import { createPersistedFlagStore } from "./persisted-flag-store"

export const BOARD_FULL_SCREEN_KEY = "astrid.boardFullScreen"

const store = createPersistedFlagStore(BOARD_FULL_SCREEN_KEY)

export const setBoardFullScreen = store.set

/** [fullScreen, toggle]. Always false on the server, so markup matches until hydration. */
export const useBoardFullScreen = store.useFlag
