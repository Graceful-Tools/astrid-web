/** A named list's saved filters, on the list and on its board, on a desktop, an iPad and a phone (ADEV-1565). */
import { test, expect } from '@playwright/test'
import { seedTask } from './utils/v1-seed'
import { gear, isBoard, open, seed, wholeBoard } from './utils/surface-fixtures'

for (const surface of ['list', 'list-board'] as const) {
  test(`a ${surface} set to Repeating: Daily keeps only its daily tasks, and still does after a reload (ADEV-1565)`, async ({ page, request }, testInfo) => {
    const s = await seed(request, surface)
    const daily = await seedTask(request, [s.listId], `Every day ${Date.now()}`, { repeating: 'daily' })
    await open(page, s)
    const area = isBoard(surface) ? wholeBoard(page, s) : page.locator('body')
    // One phone column at a time, so this asks which tasks are drawn, not which are on screen.
    const row = (taskId: string) => area.locator(`[data-task-id="${taskId}"]`)
    await expect(row(s.taskId)).toHaveCount(1)
    await expect(row(daily.id)).toHaveCount(1)

    await gear(page).click()
    const picker = page.getByTestId('repeating-filter-row').getByRole('combobox')
    await picker.scrollIntoViewIfNeeded()
    const saved = page.waitForResponse(response => response.url().includes(`/lists/${s.listId}`) && response.request().method() !== 'GET')
    await picker.click()
    await page.getByRole('option', { name: /^daily$/i }).click()
    expect((await saved).ok()).toBe(true)
    await expect(page.getByRole('listbox')).toHaveCount(0)
    // The listbox hands focus back a tick after it goes; until then the settings do not hear Escape.
    await expect(picker).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('settings-modal-card')).toHaveCount(0)

    await expect(row(s.taskId)).toHaveCount(0)
    await expect(row(daily.id)).toHaveCount(1)
    await open(page, s)
    await expect(row(daily.id)).toHaveCount(1)
    await expect(row(s.taskId)).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`${surface}-daily-only-${testInfo.project.name}.png`), animations: 'disabled' })
  })
}
