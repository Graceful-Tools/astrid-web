import { test, expect } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'

/**
 * Settings > Import tasks (ADEV-1733), against the real server: choose a file, read the preview,
 * confirm, and the tasks are there. The same file again adds nothing.
 */
test('a CSV is previewed, imported once, and not imported twice', async ({ page, request }) => {
  const run = Date.now()
  const list = `Imported ${run}`
  const title = `Water the plants ${run}`
  const csv = `title,due,list\n${title},2031-03-04,${list}\nRepot the fern ${run},,${list}\n`
  const file = { name: 'tasks.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) }
  const findTask = async () => {
    const response = await request.get('/api/v1/tasks?limit=1000')
    expect(response.ok()).toBeTruthy()
    const { tasks } = (await response.json()) as { tasks: Array<{ title: string; isAllDay: boolean; dueDateTime: string }> }
    return tasks.filter(task => task.title === title)
  }

  await gotoWithRetry(page, '/settings')
  await page.locator('[data-settings-page="import"]').first().click()
  await expect(page).toHaveURL(/\/settings\/import$/)

  await page.getByTestId('import-file').setInputFiles(file)
  const preview = page.getByTestId('import-preview')
  await expect(preview).toContainText('Tasks to add: 2')
  await expect(preview).toContainText(title)
  await expect(preview).toContainText(`New lists: ${list}`)
  expect(await findTask()).toHaveLength(0)

  await page.getByTestId('import-confirm').click()
  await expect(page.getByTestId('import-result')).toContainText('Tasks added: 2')
  const [task] = await findTask()
  expect(task).toMatchObject({ isAllDay: true, dueDateTime: '2031-03-04T00:00:00.000Z' })

  await page.getByTestId('import-file').setInputFiles(file)
  await expect(preview).toContainText('Everything in this file is already here.')
  await expect(page.getByTestId('import-confirm')).toHaveCount(0)
})
