/**
 * The decisions behind the one add-task control (task f699462a).
 *
 * The control renders in two placements — pinned to the bottom of the 1-column
 * view, and in the flow above the list in 2- and 3-column. Everything that
 * differs between those placements is decided here, as pure functions, so the
 * component stays a rendering concern and the rules are testable without a DOM.
 *
 * The hashtag helpers came from enhanced-task-creation.tsx, the separate desktop
 * input this task retired. Its `#list` autocomplete moved here so the merged
 * control kept it — and so the 1-column placement gained it.
 */

import type { TaskList } from '@/types/task'
import { orderListsForPicker } from '@/lib/status-lists'

export type QuickAddPlacement = 'inline' | 'fixed-bottom'

/**
 * The quick-add sheet's List row (ADEV-930; iOS ADEV-927 is the design, astrid-core CONTRACTS D78
 * the rule): offered only in a project with more than one list, and never in a lane, which is the
 * list. `choices` come from core's `projectViewNewTask`; a pick holds while the view is open and
 * the new task takes that list's defaults.
 */
export interface QuickAddListPicker {
  choices: TaskList[]
  onPick: (listId: string) => void
}
export type LayoutType = '1-column' | '2-column' | '3-column'

/**
 * Width at which the create button has room for its label. Below this the
 * button is the icon-only square the 1-column bar uses; at or above it the
 * words fit without squeezing the textarea.
 */
export const ADD_TASK_LABEL_MIN_WIDTH = 420

/**
 * `containerWidth` is null until the control has been measured. Assuming "wide"
 * before then makes the label appear and then vanish on the next frame in a
 * narrow column, so an unmeasured control stays icon-only.
 */
export function shouldShowAddTaskLabel(
  placement: QuickAddPlacement,
  containerWidth: number | null,
): boolean {
  if (placement !== 'inline') return false
  if (containerWidth === null) return false
  return containerWidth >= ADD_TASK_LABEL_MIN_WIDTH
}

export interface HashtagQuery {
  /** Lower-cased text typed after the `#`, empty for a bare `#`. */
  query: string
  /** Index of the `#` itself, so a selection can replace from there. */
  start: number
}

/**
 * Only a hashtag still being typed — one running to the end of the value —
 * opens the dropdown. A finished `#groceries` earlier in the title must not
 * re-open it every time a later word is typed.
 */
export function findHashtagQuery(value: string): HashtagQuery | null {
  const match = value.match(/#([^\s]*)$/)
  if (!match) return null
  return { query: match[1].toLowerCase(), start: match.index! }
}

const dashed = (name: string) => name.toLowerCase().replace(/\s+/g, '-')

/**
 * The `#list` matcher (ADEV-946). A tag names a list by its name spelled with spaces, dashes,
 * underscores or nothing between the words. The dropdown asks `partial` (the fragment still being
 * typed); a finished tag is `exact`, which the lazy parser (lib/parse-task-input.ts) applies with
 * the same spellings, pinned by tests/lib/task-composer-adev-946.test.ts.
 */
export function listNameMatchesHashtag(
  listName: string,
  tag: string,
  mode: 'exact' | 'partial',
): boolean {
  const name = listName.toLowerCase()
  const needle = tag.toLowerCase()
  const spellings = [name, name.replace(/\s+/g, '-'), name.replace(/\s+/g, '_'), name.replace(/\s+/g, '')]
  return spellings.some(spelling => (mode === 'exact' ? spelling === needle : spelling.includes(needle)))
}

export function filterListsForHashtag(
  lists: TaskList[],
  query: string,
  limit = 5,
): TaskList[] {
  // Ordered here, not trusted from the caller: the client holds lists in heap
  // order, which puts the busiest list last (AWTD-1308).
  return orderListsForPicker(lists)
    // A virtual list ("Today", "Assigned") is a view, not somewhere a task lands.
    .filter(list => !list.isVirtual)
    .filter(list => listNameMatchesHashtag(list.name, query, 'partial'))
    .slice(0, limit)
}

/** Swaps the fragment being typed for the list's `#dashed-tag`, plus a space. */
export function applyHashtagSelection(value: string, listName: string): string {
  const match = findHashtagQuery(value)
  if (!match) return value
  return `${value.substring(0, match.start)}#${dashed(listName)} `
}

export interface QuickAddPlaceholder {
  key: string
  params?: Record<string, string>
}

/**
 * The quick-add prompt: "Add a task..." — the same in every placement and
 * layout, as on Mac and iOS (AWTD-1164). It used to vary by layout ("Add task
 * to <list>..." in 3-column), which was longer, inconsistent, and logic no
 * other surface shared. The arguments stay so callers need not change.
 */
export function quickAddPlaceholder(_where: {
  placement: QuickAddPlacement
  layoutType?: LayoutType
  listName?: string
}): QuickAddPlaceholder {
  return { key: 'tasks.addTaskPlaceholder' }
}
