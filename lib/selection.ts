/**
 * Bulk edit by extending the selection (ADEV-705; the rule is astrid-core's, ADEV-696).
 *
 * There is no bulk mode and no toolbar: the selection grows from one task to several, and the
 * actions that already work on one task work on all of them. Core owns both questions this file
 * asks, through the browser door, and web keeps no copy of either:
 *
 * - `selection`: what one gesture (click, shift+click, shift+arrow, cmd/ctrl+click, escape, or a
 *   refresh after a re-sort) does to the selection. By task id, so a re-sort changes nothing.
 * - `selectionPlan`: which of the selected tasks an action reaches, and which are skipped and why.
 *
 * Until the door has loaded, on a build that predates the rules, and when core errors, both
 * answer null: the caller keeps the single selection it had, which is what every client did
 * before. Fixture: packages/astrid-rules/fixtures/selection.json.
 */

import { browserCoreRules } from '@/lib/core-rules/browser'

/** `ids` in selection order; `focus` is the task last selected (the detail pane shows it). */
export interface SelectionState {
  ids: string[]
  anchor: string | null
  focus: string | null
}

export type SelectionGesture =
  | { kind: 'click' | 'extend' | 'toggle'; id: string }
  | { kind: 'step'; direction: 'up' | 'down' }
  | { kind: 'clear' }
  | { kind: 'refresh' }

export type SelectionAction =
  | { kind: 'complete' | 'reopen' | 'setPriority' | 'setDueDate' | 'setAssignee' | 'addToList' | 'removeFromList' | 'close' | 'delete' }
  | { kind: 'moveToColumn'; waiting?: boolean; namesCondition?: boolean }

export interface SelectionTarget {
  id: string
  canEdit?: boolean
  found?: boolean
  hasWaitCondition?: boolean
}

export type SkipReason = 'cannotEdit' | 'needsWaitCondition' | 'notFound'

export interface SelectionPlan {
  applied: string[]
  skipped: { id: string; reason: SkipReason }[]
  notice: { skipped: number; reasons: { reason: SkipReason; count: number }[] } | null
}

/**
 * What a click on a row or card carries to the selection: the modifier keys, and where the click
 * is. A list row is in the one displayed list; a board card is in its column, which is as far as a
 * Shift range reaches, while Cmd/Ctrl+click may add a card from any column on screen.
 */
export interface ClickModifiers {
  shiftKey?: boolean
  metaKey?: boolean
  ctrlKey?: boolean
  displayedIds?: readonly string[]
  visibleIds?: readonly string[]
}

export const EMPTY_SELECTION: SelectionState = { ids: [], anchor: null, focus: null }

/** A selection of exactly this task. */
export function selectionOf(id: string): SelectionState {
  return id ? { ids: [id], anchor: id, focus: id } : EMPTY_SELECTION
}

/** One question to core's door; null while it is not there or when it cannot answer. */
export function askCore<T>(kind: 'selection' | 'selectionPlan' | 'rowSwipe' | 'listOpening' | 'astridReply', body: Record<string, unknown>): T | null {
  const door = browserCoreRules()
  if (!door?.answers(kind)) return null
  try {
    const reply = JSON.parse(door.runJson(JSON.stringify({ kind, ...body }))) as { ok?: boolean; value?: T }
    return reply.ok === true && reply.value ? reply.value : null
  } catch {
    return null
  }
}

/**
 * The selection after `gesture`, over `displayed` (the one list or board column the gesture is in).
 * `visible` is every task on screen, which lets cmd/ctrl+click add a card from another column.
 */
export function stepSelection(
  selection: SelectionState,
  gesture: SelectionGesture,
  displayed: readonly string[],
  visible?: readonly string[],
): SelectionState | null {
  return askCore<SelectionState>('selection', { selection, gesture, displayed, ...(visible ? { visible } : {}) })
}
