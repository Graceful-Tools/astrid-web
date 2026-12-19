/**
 * The centre surfaces and add fields e2e/surface-matrix.spec.ts walks (ADEV-982).
 *
 * Kept apart from the spec so tests/rules/surface-matrix-names-every-surface.test.ts can read it
 * under vitest: a spec cannot be imported outside Playwright.
 */

/** What the centre pane shows: a list or a project, each as a list view and as a board. */
export const SURFACES = ['list', 'list-board', 'project-list', 'project-board'] as const
export type Surface = (typeof SURFACES)[number]

/**
 * Every `TaskComposer` `context.surface`, and the matrix surfaces that draw it. A new add field
 * must be named here, and then the spec has to type into it.
 */
export const COMPOSER_SURFACES: Record<string, readonly Surface[]> = {
  list: ['list'],
  project: ['project-list'],
  // One bar for a column on either board: a list's own board and a project's.
  projectBoardColumn: ['list-board', 'project-board'],
}
