/**
 * Hiding board states in the list view (ADEV-397).
 *
 * "Hide Waiting and Done", or "hide everything except Waiting": a multi-select over the
 * board's columns (lib/task-status.ts `boardColumnsFor`) — Inbox, the built-in states, the
 * project's custom ones and Done. Stored as the columns that are HIDDEN, so a state added
 * later shows up by default, in one scalar view preference like `filterProjectField`
 * (lib/project-field-filter.ts): comma-separated column ids, `null` for "show all".
 *
 * Pure, so the rule is pinned by tests and shared by the list view and the board.
 */

import { VIRTUAL_DONE_COLUMN_ID, VIRTUAL_INBOX_COLUMN_ID } from '@/lib/board-core-hook'
import { DONE_COLUMN_ID, INBOX_COLUMN_ID, taskColumnId, type TaskLike } from '@/lib/task-status'

/**
 * The project board's ids for Inbox and Done. Web saved these until ADEV-1450, and no matcher knows
 * them, so hiding either column hid nothing. A saved one reads as the column the person picked.
 */
const SAVED_BOARD_IDS: Record<string, string> = {
  [VIRTUAL_INBOX_COLUMN_ID]: INBOX_COLUMN_ID,
  [VIRTUAL_DONE_COLUMN_ID]: DONE_COLUMN_ID,
}

/** The column ids a stored preference hides. Tolerant: anything unreadable hides nothing. */
export function parseHiddenStatuses(value: string | null | undefined): string[] {
  if (typeof value !== 'string') return []
  return [...new Set(value.split(',').map(id => id.trim()).filter(Boolean).map(id => SAVED_BOARD_IDS[id] ?? id))]
}

/** A stored preference under the ids every matcher reads, astrid-core's included. */
export function readableHiddenStatuses(value: string | null | undefined): string | null {
  return formatHiddenStatuses(parseHiddenStatuses(value))
}

/** The preference to store for a set of hidden column ids; `null` clears it. */
export function formatHiddenStatuses(ids: readonly string[]): string | null {
  const unique = [...new Set(ids.map(id => id.trim()).filter(Boolean))]
  return unique.length > 0 ? unique.join(',') : null
}

/** Whether a task's board state is not hidden. */
export function matchesStatusFilter(task: TaskLike, hidden: readonly string[]): boolean {
  return hidden.length === 0 || !hidden.includes(taskColumnId(task))
}

/** Toggle one column in or out of the hidden set. */
export function toggleHiddenStatus(hidden: readonly string[], columnId: string): string[] {
  return hidden.includes(columnId) ? hidden.filter(id => id !== columnId) : [...hidden, columnId]
}
