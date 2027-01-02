/**
 * The "Filtered" line over a list, a project and My Tasks, on a desktop, an iPad and a phone (ADEV-1707):
 * turn a filter on, see the line, tap Clear, and see every task again in the same order.
 */
import path from 'node:path'
import { test, expect, type APIRequestContext, type Page, type TestInfo } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { clearTasks, freshList, row, seedTask } from './utils/v1-seed'
import { isProject, open, seed, wholeBoard, type Seed } from './utils/surface-fixtures'

const line = (page: Page) => page.getByTestId('filtered-line')
const words = (page: Page) => page.getByTestId('filtered-line-words')
const clear = (page: Page) => page.getByTestId('filtered-line-clear')
const hide = (page: Page) => page.getByTestId('filtered-line-hide')
const shot = (page: Page, testInfo: TestInfo, name: string) =>
  page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: 'disabled' })

/** Where a surface keeps this person's view of it. */
const viewUrl = (s: Seed) => (isProject(s.surface) ? `/api/v1/projects/${s.projectId}/board-rows` : `/api/v1/lists/${s.listId}`)

async function saveView(request: APIRequestContext, s: Seed, data: Record<string, unknown>) {
  const saved = await request.put(viewUrl(s), { data })
  expect(saved.ok(), await saved.text()).toBeTruthy()
}

async function savedView(request: APIRequestContext, s: Seed): Promise<Record<string, unknown>> {
  const body = await (await request.get(viewUrl(s))).json()
  return isProject(s.surface) ? body.view : body.list
}

/** One slim line that fits its view, with Clear whole inside it and a finger's width to touch. */
async function expectSlimLine(page: Page) {
  await expect(line(page)).toBeVisible()
  // The view menu opens over the line, and covers it until it has closed.
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(clear(page)).toBeInViewport({ ratio: 1 })
  const size = await line(page).evaluate(bar => {
    const button = bar.querySelector<HTMLElement>('[data-testid="filtered-line-clear"]')!
    const touch = (target: HTMLElement) => {
      const box = target.getBoundingClientRect()
      const centre = { x: box.left + box.width / 2, y: box.top + box.height / 2 }
      const hit = (dx: number, dy: number) => document.elementFromPoint(centre.x + dx, centre.y + dy) === target
      return [hit(0, -21), hit(0, 21), hit(-21, 0), hit(21, 0)]
    }
    return {
      height: bar.getBoundingClientRect().height,
      overflow: bar.scrollWidth - bar.clientWidth,
      clearInside: button.getBoundingClientRect().right <= bar.getBoundingClientRect().right,
      touch: touch(button),
      hideTouch: touch(bar.querySelector<HTMLElement>('[data-testid="filtered-line-hide"]')!),
    }
  })
  expect(size.height).toBeLessThan(40)
  expect(size.clearInside).toBe(true)
  // The touch area may reach past the bar; nothing that is drawn may. Neither button takes the other's.
  expect(size.touch).toEqual([true, true, true, true])
  expect(size.hideTouch).toEqual([true, true, true, true])
}

for (const surface of ['list', 'list-board', 'project-list', 'project-board'] as const) {
  test(`a ${surface} says it is filtered, and Clear shows every task again in the same order`, async ({ page, request }, testInfo) => {
    const s = await seed(request, surface)
    const urgent = await seedTask(request, [s.listId], `Urgent ${Date.now()}`, { priority: 3 })
    await saveView(request, s, { sortBy: 'priority' })
    await open(page, s)
    const board = surface.endsWith('board')
    const task = (title: string) => (board ? wholeBoard(page, s).getByText(title) : row(page, title))
    await expect(task(urgent.title)).toHaveCount(1)
    await expect(task(s.taskTitle)).toHaveCount(1)
    await expect(line(page)).toHaveCount(0)

    await saveView(request, s, { filterPriority: '3' })
    // A wide window comes back to a list's list view, so its board is chosen again. A project's is saved.
    const reopen = () => (surface === 'list-board' ? open(page, s) : page.reload())
    await reopen()
    await expect(words(page)).toHaveText('Filtered: Highest priority')
    await expect(task(s.taskTitle)).toHaveCount(0)
    await expect(task(urgent.title)).toHaveCount(1)
    await expectSlimLine(page)
    await shot(page, testInfo, `${surface}-filtered`)

    await words(page).click()
    await expect(page.getByTestId('settings-modal-card')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('settings-modal-card')).toHaveCount(0)

    const saved = page.waitForResponse(response => response.url().includes(viewUrl(s)) && response.request().method() === 'PUT')
    await clear(page).click()
    expect((await saved).ok()).toBe(true)
    await expect(line(page)).toHaveCount(0)
    await expect(task(s.taskTitle)).toHaveCount(1)
    await expect(task(urgent.title)).toHaveCount(1)
    expect((await savedView(request, s)).sortBy).toBe('priority')

    await reopen()
    await expect(task(s.taskTitle)).toHaveCount(1)
    await expect(line(page)).toHaveCount(0)
    if (!board) {
      const titles = await page.locator('[data-task-id]').allInnerTexts()
      const at = (title: string) => titles.findIndex(text => text.includes(title))
      expect(at(urgent.title)).toBeLessThan(at(s.taskTitle))
    }
    await shot(page, testInfo, `${surface}-cleared`)
  })
}

for (const surface of ['list', 'list-board', 'project-list', 'project-board'] as const) {
  test(`on a ${surface} Hide removes the line and keeps the filter; a reload shows it briefly, and a changed filter brings it back (ADEV-1750)`, async ({ page, request }, testInfo) => {
    const s = await seed(request, surface)
    const urgent = await seedTask(request, [s.listId], `Urgent ${Date.now()}`, { priority: 3 })
    await saveView(request, s, { filterPriority: '3' })
    await open(page, s)
    const board = surface.endsWith('board')
    const task = (title: string) => (board ? wholeBoard(page, s).getByText(title) : row(page, title))
    const stillFiltered = async () => {
      await expect(task(urgent.title)).toHaveCount(1)
      await expect(task(s.taskTitle)).toHaveCount(0)
    }
    await expectSlimLine(page)
    await shot(page, testInfo, `${surface}-with-hide`)

    await hide(page).click()
    await expect(line(page)).toHaveCount(0)
    await stillFiltered()
    expect((await savedView(request, s)).filterPriority).toBe('3')
    await shot(page, testInfo, `${surface}-hidden`)

    await page.reload()
    // A wide window comes back to a list's list view, where the line is the same one.
    await expect(words(page)).toHaveText('Filtered: Highest priority')
    await expect(line(page)).toHaveCount(0, { timeout: 12_000 })

    await saveView(request, s, { filterPriority: '2' })
    await page.reload()
    await expect(words(page)).toHaveText('Filtered: High priority')
  })
}

for (const surface of ['list', 'project-list'] as const) {
  test(`on a ${surface} the line stays over "No matching tasks", cut to one line, and Clear brings them back`, async ({ page, request }, testInfo) => {
    const s = await seed(request, surface)
    await saveView(request, s, { filterPriority: '3', filterAssignedBy: 'not_current_user', filterRepeating: 'weekly', filterDueDate: 'this_month' })
    await open(page, s)
    const empty = page.locator(s.projectId ? '[data-testid="project-list-empty"]' : '#task_list_area').getByTestId('empty-state')
    await expect(empty).toContainText('No matching tasks')
    await expect(words(page)).toHaveText(/^Filtered: .+ \+ 3 more$/)
    await expectSlimLine(page)
    const [bar, below] = [(await line(page).boundingBox())!, (await empty.boundingBox())!]
    expect(bar.y + bar.height).toBeLessThanOrEqual(below.y)
    await expect(empty.getByRole('button', { name: /clear/i })).toHaveCount(0)
    await shot(page, testInfo, `${surface}-nothing-matching`)
    for (const theme of ['light', 'dark']) {
      await page.evaluate(name => {
        document.documentElement.classList.remove('ocean', 'light', 'dark')
        document.documentElement.classList.add(name)
      }, theme)
      await shot(page, testInfo, `${surface}-nothing-matching-${theme}`)
    }

    // Words longer than the line are cut; Clear stays whole.
    await words(page).evaluate(text => text.append(' and a very long name that no phone, iPad or desktop has room for'.repeat(6)))
    await expectSlimLine(page)
    await page.reload()

    await clear(page).click()
    await expect(row(page, s.taskTitle)).toHaveCount(1)
    await expect(line(page)).toHaveCount(0)
  })
}

test.describe('My Tasks', () => {
  const PREFERENCES = '/api/v1/users/me/my-tasks-preferences'
  const NO_FILTER = {
    filterPriority: [], filterDueDate: 'all', filterCompletion: 'default', sortBy: 'auto',
    filterAssignedBy: 'all', filterHiddenStatuses: '', filterRepeating: 'all', filterInLists: 'dont_filter',
  }
  const save = async (request: APIRequestContext, data: Record<string, unknown>) => {
    const response = await request.patch(PREFERENCES, { data })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
  // The view belongs to the account, so each device signs in as its own and none narrows another's.
  const SEATS: Record<string, string> = { 'surface-matrix-ipad': 'viewer.json', 'surface-matrix-phone': 'project-member.json' }
  test.use({
    storageState: async ({}, provide, testInfo) => provide(path.resolve('.auth', SEATS[testInfo.project.name] ?? 'outsider.json')),
  })
  test.beforeEach(({ request }) => save(request, NO_FILTER))
  test.afterEach(async ({ request }) => {
    await save(request, NO_FILTER)
    await clearTasks(request, 'Home')
  })

  test('says it is filtered, and Clear shows every task again with the same sort', async ({ page, request }, testInfo) => {
    const { user } = (await (await request.get('/api/auth/session')).json()) as { user: { id: string } }
    const list = await freshList(request, 'Home')
    const daily = await seedTask(request, [list.id], `Water plants ${Date.now()}`, { assigneeId: user.id, repeating: 'daily' })
    const once = await seedTask(request, [list.id], `Buy milk ${Date.now()}`, { assigneeId: user.id })
    await save(request, { sortBy: 'priority', filterRepeating: 'daily' })

    await gotoWithRetry(page, '/')
    await expect(row(page, daily.title)).toBeVisible()
    await expect(row(page, once.title)).toHaveCount(0)
    await expect(words(page)).toHaveText(/^Filtered: /)
    await expectSlimLine(page)
    await shot(page, testInfo, 'my-tasks-filtered')

    // Hide, then the moment a reload gives it (ADEV-1750).
    await hide(page).click()
    await expect(line(page)).toHaveCount(0)
    await expect(row(page, once.title)).toHaveCount(0)
    await page.reload()
    await expect(line(page)).toBeVisible()

    await expect(line(page)).toHaveCount(0, { timeout: 12_000 })
    await page.evaluate(() => window.localStorage.removeItem('astrid-filtered-line-hidden'))
    await page.reload()
    await expect(row(page, daily.title)).toBeVisible()

    await words(page).click()
    await expect(page.getByTestId('settings-modal-card').getByTestId('repeating-filter-row')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('settings-modal-card')).toHaveCount(0)

    const saved = page.waitForResponse(response => response.url().includes('my-tasks-preferences') && response.request().method() === 'PATCH')
    await clear(page).click()
    expect((await saved).ok()).toBe(true)
    await expect(row(page, once.title)).toBeVisible()
    await expect(line(page)).toHaveCount(0)
    const preferences = JSON.stringify(await (await request.get(PREFERENCES)).json())
    expect(preferences).toContain('"sortBy":"priority"')
    expect(preferences).toContain('"filterRepeating":"all"')
  })
})
