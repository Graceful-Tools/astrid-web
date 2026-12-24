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

export interface BoardOnListChoiceInput {
  /** A list was chosen and its board has not been opened for it yet. */
  pending: boolean
  hasProjectBoard: boolean
  /** Desktop (3-column) keeps the view last used, like the Mac app's `contentMode`. */
  isWideLayout: boolean
  /** A link that names a task opens that task's details, not the board. */
  hasSelectedTask: boolean
}

/**
 * ADEV-1203: on a phone or tablet, choosing a list in a project opens its board, as
 * `TaskListView.swift` does on `.onChange(of: selectedListId)`. Within the list the person
 * can still switch freely.
 */
export function shouldOpenBoardOnListChoice(input: BoardOnListChoiceInput): boolean {
  return input.pending && input.hasProjectBoard && !input.isWideLayout && !input.hasSelectedTask
}
