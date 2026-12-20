/**
 * Timings every web surface shares (ADEV-1020, W5 and W14).
 *
 * The client-behaviour audit found the same gesture or keystroke wait written out
 * with different numbers on different surfaces, for no reason a person could feel.
 */

/** How long a finger rests before it counts as a long-press (board drag, sidebar menu). */
export const LONG_PRESS_MS = 500

/** How long to wait after the last keystroke before a search request goes out. */
export const SEARCH_DEBOUNCE_MS = 300
