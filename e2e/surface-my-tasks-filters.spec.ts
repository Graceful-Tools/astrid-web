/** My Tasks' Sort & Filters offers a list's filters and applies them, on a desktop, an iPad and a phone (ADEV-1560). */
import path from 'node:path'
import { test as base, expect, type APIRequestContext } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { funnel } from './utils/surface-fixtures'
import { addMember, clearTasks, freshList, OWNER_EMAIL, row, seat, seedTask } from './utils/v1-seed'

const PREFERENCES = '/api/v1/users/me/my-tasks-preferences'
const NO_FILTER = {
  filterPriority: [], filterDueDate: 'all', filterCompletion: 'default', sortBy: 'auto',
  filterAssignedBy: 'all', filterHiddenStatuses: '', filterRepeating: 'all', filterInLists: 'dont_filter',
  includeAssigned: 'none',
}

// The view belongs to the account, so each device signs in as its own and none narrows another's.
const SEATS: Record<string, string> = { 'surface-matrix-ipad': 'viewer.json', 'surface-matrix-phone': 'project-member.json' }
const test = base.extend({
  storageState: async ({}, provide, testInfo) => provide(path.resolve('.auth', SEATS[testInfo.project.name] ?? 'outsider.json')),
})

const save = async (request: APIRequestContext, data: Record<string, unknown>) => {
  const response = await request.patch(PREFERENCES, { data })
  expect(response.ok(), await response.text()).toBeTruthy()
}

test.beforeEach(({ request }) => save(request, NO_FILTER))
test.afterEach(async ({ request }) => {
  await save(request, NO_FILTER)
  await clearTasks(request, 'Home')
})

test("My Tasks offers a list's filters, narrows by one, and is still narrowed after a reload", async ({ page, request }, testInfo) => {
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: 'disabled' })
  const { user } = (await (await request.get('/api/auth/session')).json()) as { user: { id: string } }
  const list = await freshList(request, 'Home')
  const daily = await seedTask(request, [list.id], `Water plants ${Date.now()}`, { assigneeId: user.id, repeating: 'daily' })
  const once = await seedTask(request, [list.id], `Buy milk ${Date.now()}`, { assigneeId: user.id })

  await gotoWithRetry(page, '/')
  await expect(row(page, once.title)).toBeVisible()
  const iconColour = () => funnel(page).locator('svg').first().evaluate(icon => getComputedStyle(icon).color)
  const colourWithNone = await iconColour()

  await funnel(page).click()
  const sheet = page.getByTestId('settings-modal-card')
  const ids = ['sort-by', 'show-tasks', 'due-date-filter', 'includeAssigned', 'priority-filter', 'assigned-by-filter', 'status-filter', 'repeating-filter', 'in-lists']
  for (const id of ids) {
    const line = sheet.getByTestId(`${id}-row`)
    await line.scrollIntoViewIfNeeded()
    await expect(line).toBeInViewport({ ratio: 1 })
  }
  await expect(sheet.getByTestId('assignee-filter-row')).toHaveCount(0)
  await shot('my-tasks-sheet-end')
  await sheet.getByTestId('sort-by-row').scrollIntoViewIfNeeded()
  await shot('my-tasks-sheet')

  const saved = page.waitForResponse(response => response.url().includes('my-tasks-preferences') && response.request().method() === 'PATCH')
  await sheet.getByTestId('repeating-filter-row').getByRole('combobox').click()
  await page.getByRole('option', { name: 'Daily', exact: true }).click()
  expect((await saved).ok()).toBe(true)
  await expect(page.getByRole('listbox')).toHaveCount(0)
  await shot('my-tasks-sheet-filtered')
  await page.keyboard.press('Escape')

  await expect(row(page, once.title)).toHaveCount(0)
  await expect(row(page, daily.title)).toBeVisible()
  await page.reload()
  await expect(row(page, daily.title)).toBeVisible()
  await expect(row(page, once.title)).toHaveCount(0)
  await expect(sheet).toHaveCount(0)
  expect(await iconColour()).toBe(colourWithNone)
  await shot('my-tasks-filtered')
})

test('ADEV-1747: "Assigned by: Not me" shows a task you made and somebody else gave you', async ({ page, request, browser }, testInfo) => {
  const { user } = (await (await request.get('/api/auth/session')).json()) as { user: { id: string } }
  const list = await freshList(request, 'Home')
  const other = await seat(browser, 'user.json')
  await addMember(request, list.id, OWNER_EMAIL)
  // Both made here by the reader, so only who assigned them tells the two apart.
  const own = await seedTask(request, [list.id], `Buy milk ${Date.now()}`, { assigneeId: user.id })
  const given = await seedTask(request, [list.id], `Sign the lease ${Date.now()}`, { assigneeId: null })
  const handOver = await other.request.put(`/api/v1/tasks/${given.id}`, { data: { assigneeId: user.id } })
  expect(handOver.ok(), await handOver.text()).toBeTruthy()
  await other.close()

  await save(request, { filterAssignedBy: 'not_current_user' })
  await gotoWithRetry(page, '/')
  await expect(row(page, given.title)).toBeVisible()
  await expect(row(page, own.title)).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('assigned-by-not-me.png'), animations: 'disabled' })

  // A saved filter, which web matches itself.
  const filter = await freshList(request, 'Handed to me')
  const saved = await request.put(`/api/v1/lists/${filter.id}`, {
    data: { isVirtual: true, filterAssignee: 'current_user', filterAssignedBy: 'not_current_user' },
  })
  expect(saved.ok(), await saved.text()).toBeTruthy()
  await gotoWithRetry(page, `/lists/${filter.id}`)
  await expect(row(page, given.title)).toBeVisible()
  await expect(row(page, own.title)).toHaveCount(0)
  expect((await request.delete(`/api/v1/lists/${filter.id}`)).ok()).toBe(true)
})

test('ADEV-1741: set to Today,My Tasks still shows an undated task somebody just gave you', async ({ page, request, browser }, testInfo) => {
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: 'disabled' })
  const { user } = (await (await request.get('/api/auth/session')).json()) as { user: { id: string } }
  const list = await freshList(request, 'Home')
  const other = await seat(browser, 'user.json')
  await addMember(request, list.id, OWNER_EMAIL)
  // Both made here by the reader, so only who assigned them tells the two apart.
  const own = await seedTask(request, [list.id], `Buy milk ${Date.now()}`, { assigneeId: user.id })
  const given = await seedTask(request, [list.id], `Sign the lease ${Date.now()}`, { assigneeId: null })
  const handOver = await other.request.put(`/api/v1/tasks/${given.id}`, { data: { assigneeId: user.id } })
  expect(handOver.ok(), await handOver.text()).toBeTruthy()
  expect((await handOver.json()).task.assignedBy?.id).not.toBe(user.id)
  expect((await handOver.json()).task.assignedBy).toBeTruthy()
  await other.close()

  await save(request, { filterDueDate: 'today' })
  await gotoWithRetry(page, '/')
  await expect(funnel(page)).toBeVisible()
  await expect(row(page, given.title)).toHaveCount(0)

  await funnel(page).click()
  const line = page.getByTestId('settings-modal-card').getByTestId('includeAssigned-row')
  await line.getByRole('combobox').click()
  await shot('include-assigned-choices')
  const saved = page.waitForResponse(response => response.url().includes('my-tasks-preferences') && response.request().method() === 'PATCH')
  await page.getByRole('option', { name: 'Always show recent', exact: true }).click()
  expect((await saved).ok()).toBe(true)
  await expect(page.getByRole('listbox')).toHaveCount(0)
  await shot('include-assigned-sheet')
  await page.keyboard.press('Escape')

  await expect(row(page, given.title)).toBeVisible()
  await expect(row(page, own.title)).toHaveCount(0)
  await page.reload()
  await expect(row(page, given.title)).toBeVisible()
  await expect(row(page, own.title)).toHaveCount(0)
  await shot('include-assigned-today')
})
