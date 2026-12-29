/** A project's Sort & Filters on its board, on a desktop, an iPad and a phone (ADEV-1442, ADEV-1443). */
import { test, expect } from '@playwright/test'
import { seedTask } from './utils/v1-seed'
import { funnel, open, seed } from './utils/surface-fixtures'

test.describe('a project\'s Sort & Filters', () => {
  test('offers every filter, narrows the project, and is still set after a reload (ADEV-1442)', async ({ page, request }, testInfo) => {
    const s = await seed(request, 'project-board')
    const urgent = await seedTask(request, [s.listId], `Urgent ${Date.now()}`, { priority: 3 })
    await open(page, s)
    // One phone column at a time, so this asks which cards are drawn, not which are on screen.
    const card = (title: string) => page.getByTestId('project-board').getByText(title)
    await expect(card(s.taskTitle)).toHaveCount(1)

    await funnel(page).click()
    const rows = ['sort-by', 'show-tasks', 'priority-filter', 'due-date-filter', 'assignee-filter', 'assigned-by-filter', 'repeating-filter', 'in-lists']
    for (const id of rows) {
      const picker = page.getByTestId(`project-${id}-row`).getByRole('combobox')
      await picker.scrollIntoViewIfNeeded()
      await expect(picker).toBeInViewport({ ratio: 1 })
    }
    await page.getByTestId('project-sort-by-row').scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('project-sort-and-filters-open.png'), animations: 'disabled' })
    const saved = page.waitForResponse(response => response.url().includes('/board-rows') && response.request().method() === 'PUT')
    await page.getByTestId('project-priority-filter-row').getByRole('combobox').click()
    await page.getByRole('option', { name: /highest/i }).click()
    expect((await saved).ok()).toBe(true)
    await expect(page.getByRole('listbox')).toHaveCount(0)
    await page.getByTestId('settings-modal-card').evaluate(sheet => Promise.all(sheet.getAnimations().map(animation => animation.finished)))
    await page.screenshot({ path: testInfo.outputPath('project-sort-and-filters.png') })
    await page.keyboard.press('Escape')

    await expect(card(s.taskTitle)).toHaveCount(0)
    await expect(card(urgent.title)).toHaveCount(1)
    await page.reload()
    await expect(page.getByTestId('list-sort-filters-on')).toBeVisible()
    await expect(card(urgent.title)).toHaveCount(1)
    await expect(card(s.taskTitle)).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('project-filtered.png') })
  })

  test('hides a board state, and still does after a reload (ADEV-1443)', async ({ page, request }, testInfo) => {
    const s = await seed(request, 'project-board')
    const waiting = await seedTask(request, [s.listId], `Doing ${Date.now()}`, { statusRole: 'doing' })
    await open(page, s)
    const card = (title: string) => page.getByTestId('project-board').getByText(title)
    await expect(card(waiting.title)).toHaveCount(1)

    await funnel(page).click()
    const row = page.getByTestId('project-status-filter-row')
    await row.scrollIntoViewIfNeeded()
    await row.getByRole('button').click()
    const saved = page.waitForResponse(response => response.url().includes('/board-rows') && response.request().method() === 'PUT')
    await page.getByRole('menuitemcheckbox', { name: 'Doing' }).click()
    expect((await saved).ok()).toBe(true)
    await page.getByTestId('settings-modal-card').evaluate(sheet => Promise.all(sheet.getAnimations().map(animation => animation.finished)))
    await page.screenshot({ path: testInfo.outputPath('project-board-state.png') })
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menuitemcheckbox')).toHaveCount(0)

    await expect(card(waiting.title)).toHaveCount(0)
    await page.reload()
    await expect(page.getByTestId('list-sort-filters-on')).toBeVisible()
    await expect(card(s.taskTitle)).toHaveCount(1)
    await expect(card(waiting.title)).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('project-board-state-hidden.png') })
  })
})
