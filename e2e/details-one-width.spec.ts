import { test, expect } from '@playwright/test'
import type { Page, TestInfo } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { detail, detailSettled, freshList, postJson, row, seedTask } from './utils/v1-seed'
import { IPAD_USER_AGENT } from './utils/ipad-keyboard'

/**
 * ADEV-1281: task details are one width in the list with messages, the list without them, the
 * list's board and the project's board. The list with messages showing is the reference.
 */
async function detailsWidth(page: Page, testInfo: TestInfo, name: string): Promise<number> {
  await expect(detail(page)).toBeVisible()
  await detailSettled(page) // the reveal scales the panel
  await testInfo.attach(name, { body: await page.screenshot({ path: testInfo.outputPath(`${name}.png`) }), contentType: 'image/png' })
  const box = (await detail(page).boundingBox())!
  expect(box.x, `${name}: on screen`).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width, `${name}: on screen`).toBeLessThanOrEqual(page.viewportSize()!.width)
  return box.width
}

async function showBoard(page: Page) {
  const rotator = page.getByTestId('header-view-rotator').first()
  const toggle = page.getByTestId('header-list-board-toggle').first()
  await expect(rotator.or(toggle).first()).toBeVisible()
  if (await rotator.count()) {
    for (let step = 0; step < 3 && (await rotator.getAttribute('data-current')) !== 'board'; step++) {
      const current = await rotator.getAttribute('data-current')
      await rotator.click()
      await expect(rotator).not.toHaveAttribute('data-current', current ?? '')
    }
  } else {
    await toggle.click()
    await page.getByTestId('header-view-option-board').click()
  }
}

const SCREENS = {
  desktop: { viewport: { width: 1440, height: 900 } },
  'small-desktop': { viewport: { width: 1120, height: 800 } },
  'ipad-landscape': { viewport: { width: 1180, height: 820 }, hasTouch: true, userAgent: IPAD_USER_AGENT },
  'ipad-portrait': { viewport: { width: 820, height: 1180 }, hasTouch: true, userAgent: IPAD_USER_AGENT },
}

for (const [name, use] of Object.entries(SCREENS)) {
  test.describe(name, () => {
    test.use(use)

    test('task details are one width in every view (ADEV-1281)', async ({ page, request }, testInfo) => {
      const list = await freshList(request, 'One width')
      const task = await seedTask(request, [list.id], 'Same width')

      await gotoWithRetry(page, `/lists/${list.id}`)
      await expect(page.getByTestId('chat-pane')).toBeVisible()
      await row(page, 'Same width').click()
      const reference = await detailsWidth(page, testInfo, `${name}-list-messages`)

      await gotoWithRetry(page, `/lists/${list.id}`)
      await page.getByRole('button', { name: 'Hide messages', exact: true }).click()
      await expect(page.getByTestId('chat-pane')).toHaveCount(0)
      await row(page, 'Same width').click()
      const hidden = await detailsWidth(page, testInfo, `${name}-list-messages-hidden`)
      expect.soft(Math.abs(hidden - reference), `messages hidden ${hidden}, showing ${reference}`).toBeLessThanOrEqual(1)

      // Only now: a list in a project opens on its board, not the list measured above.
      const { project } = await postJson<{ project: { id: string } }>(request, '/api/v1/projects/from-list', { listId: list.id })
      await gotoWithRetry(page, `/lists/${list.id}`)
      await showBoard(page)
      await page.getByTestId('project-status-board').locator(`[data-task-id="${task.id}"]`).getByText('Same width').click()
      const board = await detailsWidth(page, testInfo, `${name}-board`)
      expect.soft(Math.abs(board - reference), `board ${board}, list ${reference}`).toBeLessThanOrEqual(1)

      await gotoWithRetry(page, `/?project=${project.id}`)
      await expect(page.getByTestId('project-board')).toBeVisible()
      await showBoard(page)
      await page.getByTestId('project-board').locator(`[data-task-id="${task.id}"]`).getByText('Same width').first().click()
      const projectBoard = await detailsWidth(page, testInfo, `${name}-project-board`)
      expect.soft(Math.abs(projectBoard - reference), `project board ${projectBoard}, list ${reference}`).toBeLessThanOrEqual(1)
    })
  })
}
