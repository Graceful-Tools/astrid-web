/**
 * `timing.*`: the waits, debounces and feedback delays core's interaction spec reads from the iPhone
 * and iPad apps (ADEV-1021, EXCEPTIONS.md W14). All in ms. A search box, autosave or "Copied" label
 * takes its delay from here, never a literal of its own.
 *
 * Its own module, for the reason ./gesture-tokens.ts gives.
 */
import { timing } from '@/packages/astrid-design/tokens.resolved.json'

export const TIMING = {
  autosaveDebounceMs: timing['autosave-debounce-ms'],
  copyFeedbackMs: timing['copy-feedback-ms'],
  savedFeedbackMs: timing['saved-feedback-ms'],
  searchDebounceMs: timing['search-debounce-ms'],
} as const
