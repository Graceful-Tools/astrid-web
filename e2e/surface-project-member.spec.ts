/**
 * Someone who is in a project but has no seat of their own on its list, on a desktop, an iPad and a
 * phone (ADEV-1503). The server lets them change its tasks, so the app must offer it.
 */
import { test, expect } from '@playwright/test'
import { OUTSIDER_EMAIL, detail, listTasks, row, seat, seedTask } from './utils/v1-seed'
import { gotoWithRetry } from './utils/test-helpers'
import { joinProject } from './utils/join-project'
import { boardColumn, seed, showView } from './utils/surface-fixtures'

test('a project member with no seat on the list edits a task, and drags two selected cards (ADEV-1503)', async ({ request, browser }, testInfo) => {
  const s = await seed(request, 'list-board')
  const second = await seedTask(request, [s.listId], `Second pick ${Date.now()}`)
  await joinProject(request, s.projectId!, OUTSIDER_EMAIL)
  const context = await seat(browser, 'outsider.json')
  try {
    const page = await context.newPage()
    await gotoWithRetry(page, `/lists/${s.listId}`)
    await row(page, s.taskTitle).getByText(s.taskTitle).click()
    await expect(detail(page)).toContainText(s.taskTitle)
    // Read-only details draw the assignee as text; editing it takes a field.
    await detail(page).getByTestId('task-detail-assignee').getByText(/.+/).first().click()
    await expect(detail(page).getByTestId('task-detail-assignee').getByRole('textbox')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('details.png') })

    // A phone has no modifier keys to select several with.
    if (testInfo.project.name === 'surface-matrix-phone') return
    await gotoWithRetry(page, `/lists/${s.listId}`)
    await expect(page.getByTestId('header-view-rotator').or(page.getByTestId('header-list-board-toggle')).first()).toBeVisible()
    await showView(page, 'board')
    const cards = [s.taskId, second.id].map(id => boardColumn(page, s, 'inbox').locator(`[data-task-id="${id}"]`))
    for (const card of cards) {
      await card.click({ modifiers: ['Control'] })
      await expect(card).toHaveClass(/task-row-selected/)
    }
    const doing = boardColumn(page, s, 'doing')
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
    await cards[0].dispatchEvent('dragstart', { dataTransfer })
    await doing.dispatchEvent('dragenter', { dataTransfer })
    await doing.dispatchEvent('dragover', { dataTransfer })
    await doing.dispatchEvent('drop', { dataTransfer })

    await expect(doing.locator('.board-card')).toHaveCount(2)
    await page.screenshot({ path: testInfo.outputPath('board.png') })
    await expect.poll(async () => (await listTasks(request, s.listId)).map(task => (task as { statusRole?: string | null }).statusRole)).toEqual(['doing', 'doing'])
  } finally {
    await context.close()
  }
})
