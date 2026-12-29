/**
 * The centre surfaces and add fields the e2e/surface-*.spec.ts suites walk (ADEV-982).
 *
 * Kept apart from the specs so tests/rules/surface-matrix-names-every-surface.test.ts can read it
 * under vitest: a spec cannot be imported outside Playwright.
 */

/** What the centre pane shows: a list or a project, each as a list view and as a board. */
export const SURFACES = ['list', 'list-board', 'project-list', 'project-board'] as const
export type Surface = (typeof SURFACES)[number]

/**
 * The surfaces e2e/surface-add-task.spec.ts types into. A project's board is two: grouped, a row of
 * columns per list (`project-board`), and flat, one row for the whole project (ADEV-1466).
 */
export const ADD_SURFACES = [...SURFACES, 'project-board-flat'] as const
export type AddSurface = (typeof ADD_SURFACES)[number]

/** The three board layouts e2e/surface-board-behaviour.spec.ts holds to one behaviour (ADEV-1477). */
export const BOARD_LAYOUTS = ['list-board', 'project-board', 'project-board-flat'] as const
export type BoardLayout = (typeof BOARD_LAYOUTS)[number]

/**
 * Every `TaskComposer` `context.surface`, and the add surfaces that draw it. A new add field
 * must be named here, and then e2e/surface-add-task.spec.ts has to type into it.
 */
export const COMPOSER_SURFACES: Record<string, readonly AddSurface[]> = {
  list: ['list'],
  project: ['project-list'],
  // One bar for a column on every board: a list's own, and a project's grouped and flat ones.
  projectBoardColumn: ['list-board', 'project-board', 'project-board-flat'],
}
