/**
 * Timings every web surface shares (ADEV-1020, W5 and W14), read from astrid-core's `gesture.*` and
 * `timing.*` tokens (ADEV-1021). The values are iOS's; web restates none of them.
 */
import { gesture, timing } from '@/packages/astrid-design/tokens.resolved.json'

// Property reads, not the GESTURE / TIMING objects: those carry every token, and this module is in
// the first load of most routes (scripts/check-route-bundle-budget.ts).

/** How long a finger rests before it counts as a long-press (board drag, sidebar menu). */
export const LONG_PRESS_MS = gesture['long-press-ms']

/** How far a resting finger may drift, in px, before the long-press is cancelled. */
export const LONG_PRESS_SLOP_PX = gesture['long-press-slop']

/** How long to wait after the last keystroke before a search request goes out. */
export const SEARCH_DEBOUNCE_MS = timing['search-debounce-ms']

/** How long to wait after the last edit before a setting saves itself. */
export const AUTOSAVE_DEBOUNCE_MS = timing['autosave-debounce-ms']

/** How long a "Copied" label stays before it reverts. */
export const COPY_FEEDBACK_MS = timing['copy-feedback-ms']

/** How long a "Saved" confirmation stays before it clears. */
export const SAVED_FEEDBACK_MS = timing['saved-feedback-ms']
