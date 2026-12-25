import { askCore } from '@/lib/selection'

export interface BoardModeTransition {
  prevTaskViewMode: 'list' | 'board'
  nextTaskViewMode: 'list' | 'board'
}

/**
 * True only when `taskViewMode` just transitioned from 'list' → 'board'.
 *
 * Bug history (task a1e5c0ff follow-up): the previous effect fired the
 * "leave chat / close task detail" side-effects whenever `taskViewMode`
 * happened to equal 'board' on a render. While the user was in board view,
 * any other state change (e.g. tapping the Messages segment to flip
 * `activePanel` to 'chat') would re-render the component and the effect
 * would slam `activePanel` back to 'tasks', making Messages appear broken.
 *
 * We only want to clear the chat panel and close the task detail at the
 * moment of entry, not for the duration of the stay.
 */
export function didEnterBoardMode({ prevTaskViewMode, nextTaskViewMode }: BoardModeTransition): boolean {
  return nextTaskViewMode === 'board' && prevTaskViewMode !== 'board'
}

export interface ListOpeningInput {
  /** The list is in a project, so it has a board. */
  hasBoard: boolean
  /** The wide (3-column) layout. */
  wide?: boolean
  /** The primary pointer is a finger: what tells a tablet on its side from a desktop window. */
  touch?: boolean
  /** A link that names a task opens that task's details, not the board. */
  namesTask?: boolean
}

export type ListOpeningView = 'board' | 'list' | 'keep'

/** The answer until the browser door has loaded; a test replays core's fixture through it. */
function listOpeningFallback({ hasBoard, wide, touch, namesTask }: ListOpeningInput): ListOpeningView {
  if (!hasBoard) return 'list'
  return namesTask || (wide && !touch) ? 'keep' : 'board'
}

/**
 * Which view a chosen list opens in: astrid-core's `listOpening` (ADEV-1240). A phone or tablet
 * opens a project's list on its board, upright or on its side, as the iPhone and iPad apps do; a
 * wide window with a mouse keeps the view last used, as the Mac app does.
 */
export function listOpening(input: ListOpeningInput): ListOpeningView {
  return askCore<{ view: ListOpeningView }>('listOpening', { ...input })?.view ?? listOpeningFallback(input)
}

/**
 * ADEV-1203: whether to switch to the board now. `pending` is that a list was chosen and its board
 * has not been opened for it yet; within the list the person can still switch freely.
 */
export function shouldOpenBoardOnListChoice({ pending, ...input }: ListOpeningInput & { pending: boolean }): boolean {
  return pending && listOpening(input) === 'board'
}
