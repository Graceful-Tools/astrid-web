/**
 * What every e2e/surface-*.spec.ts suite shares (ADEV-982, split in ADEV-1466): a seeded surface,
 * getting to it, its header controls, its add fields and its board columns.
 */
import { expect } from '@playwright/test'
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { freshList, seedTask, postJson, listTasks, type ApiTask } from './v1-seed'
import { gotoWithRetry } from './test-helpers'
import type { AddSurface, Surface } from './surface-matrix'
import boardFixture from '../../packages/astrid-rules/fixtures/board.json'

export type Seed = { surface: AddSurface; listId: string; projectId: string | null; taskId: string; taskTitle: string }

/** A board task's column as saved: its status role, or null for Inbox and for Done (`completed`). */
export type SavedTask = ApiTask & { statusRole: string | null }

export const isProject = (surface: AddSurface) => surface.startsWith('project')
export const isBoard = (surface: AddSurface) => surface.includes('board')

/** A list holding one task, put in a project for every surface but the plain list. */
export async function seed(request: APIRequestContext, surface: Surface): Promise<Seed> {
  const list = await freshList(request, `Matrix ${surface}`)
  const taskTitle = `Seed ${surface} ${Date.now()}`
  const task = await seedTask(request, [list.id], taskTitle)
  let projectId: string | null = null
  if (surface !== 'list') {
    const { project } = await postJson<{ project: { id: string } }>(request, '/api/v1/projects/from-list', { listId: list.id })
    projectId = project.id
  }
  return { surface, listId: list.id, projectId, taskId: task.id, taskTitle }
}

/** List, or board: the icon toggle on a wide header, the rotator that cycles list, messages, board elsewhere. */
export async function showView(page: Page, view: 'list' | 'board') {
  const rotator = page.getByTestId('header-view-rotator').first()
  if (await rotator.count()) {
    for (let step = 0; step < 3; step++) {
      const current = await rotator.getAttribute('data-current')
      if (current === view) break
      await rotator.click()
      // The click returns before the header redraws, so wait for the step to land.
      await expect(rotator).not.toHaveAttribute('data-current', current ?? '')
    }
    await expect(rotator).toHaveAttribute('data-current', view)
    return
  }
  await page.getByTestId('header-list-board-toggle').click()
  await page.getByTestId(`header-view-option-${view}`).click()
}

export async function open(page: Page, s: Seed) {
  await gotoWithRetry(page, s.projectId && isProject(s.surface) ? `/?project=${s.projectId}` : `/lists/${s.listId}`)
  // A project is drawn once the projects have loaded, so wait for the board itself.
  if (isProject(s.surface)) await expect(page.getByTestId('project-board')).toBeVisible()
  // A named list has one gear and no funnel (ADEV-997); a project still draws both.
  await expect(isProject(s.surface) ? funnel(page) : gear(page)).toBeVisible()
  if (s.surface === 'list') return
  await showView(page, isBoard(s.surface) ? 'board' : 'list')
}

export const sidebarToggle = (page: Page, name: 'Show sidebar' | 'Hide sidebar') => page.getByRole('button', { name, exact: true })
export const gear = (page: Page) => page.getByRole('button', { name: /^(admin settings|project settings)$/i })
export const funnel = (page: Page) => page.getByRole('button', { name: /^sort & filters$/i })

/** The add field of a list view, wherever the layout puts it. */
export const listAddField = (page: Page) => page.getByPlaceholder(/^Add (a )?task/i).locator('visible=true').first()

/** Every board's columns, by the name its tests use. Inbox and Done are not status roles, so core names them. */
export type Column = 'inbox' | 'ready' | 'doing' | 'done'
const columnId = (column: Column) =>
  ({ inbox: boardFixture.virtualInboxColumnId, ready: 'ready', doing: 'doing', done: boardFixture.virtualDoneColumnId })[column]

/** The add bar a surface draws for one column, by the test id each surface gives its bars. */
export const barId = (s: Seed, column: Column) => {
  if (s.surface === 'project-board-flat') return `project-board-add-flat-${columnId(column)}`
  return isProject(s.surface) ? `project-board-add-${s.listId}-${columnId(column)}` : `status-add-${columnId(column)}`
}
export const columnAddField = (page: Page, s: Seed, column: Column) => page.getByTestId(barId(s, column)).locator('textarea, input').first()

/** One column on screen. A grouped project board has one per list, so it is this list's. */
export function boardColumn(page: Page, s: Seed, column: Column): Locator {
  if (s.surface === 'project-board-flat') return page.getByTestId(`project-board-cell-flat-${columnId(column)}`)
  return page.getByTestId(isProject(s.surface) ? `project-board-cell-${s.listId}-${columnId(column)}` : `status-column-${column}`)
}

/** The whole board, every list and column of it. */
export const wholeBoard = (page: Page, s: Seed) => page.getByTestId(isProject(s.surface) ? 'project-board' : 'project-status-board')

export async function findTask(request: APIRequestContext, listId: string, title: string): Promise<SavedTask> {
  const task = (await listTasks(request, listId)).find(candidate => candidate.title === title)
  expect(task, `no task titled ${title} in the list`).toBeTruthy()
  return task as SavedTask
}

/** The task once the server has it: a new task is drawn before it is saved. */
export async function savedTask(request: APIRequestContext, listId: string, title: string): Promise<SavedTask> {
  await expect.poll(async () => (await listTasks(request, listId)).map(task => task.title), { message: `${title} is saved in its list` }).toContain(title)
  return findTask(request, listId, title)
}
