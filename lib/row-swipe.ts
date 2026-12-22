/**
 * What a swipe on a task row offers (ADEV-1089; the rule is astrid-core's `rowSwipe`, ADEV-1100).
 *
 * A list row has one swipe: a trailing Delete, destructive, performed by a full swipe. Core answers
 * which actions, on which side and whether a full swipe performs them, so web keeps no copy of it. A
 * board card has no swipe (the carousel owns horizontal pans), and neither has a row the viewer cannot
 * edit. Distances come from `gesture.swipe-*` (lib/design/gesture-tokens.ts), never from here.
 *
 * Until the door has loaded, on a build that predates the rule, and when core errors, this answers
 * null: the row does not move, which is what every row did before. Fixture:
 * packages/astrid-rules/fixtures/row-swipe.json.
 */

import { askCore } from '@/lib/selection'

export interface RowSwipeAction {
  action: 'delete'
  tone: 'destructive'
  fullSwipePerforms: boolean
  /** An i18n key, `actions.delete`. */
  labelKey: string
}

export interface RowSwipeActions {
  leading: RowSwipeAction[]
  trailing: RowSwipeAction[]
}

export interface RowSwipeRow {
  id: string
  canEdit?: boolean
  found?: boolean
}

export function askRowSwipe(row: RowSwipeRow, surface: 'list' | 'board' = 'list'): RowSwipeActions | null {
  return askCore<RowSwipeActions>('rowSwipe', { row, surface })
}
