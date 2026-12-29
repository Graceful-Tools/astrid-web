import { test, expect } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { settled } from './utils/settled'
import { detail, freshList, row, seedTask } from './utils/v1-seed'
import { IPAD_USER_AGENT, KEYBOARD_HEIGHT, fakeIPadKeyboard } from './utils/ipad-keyboard'

/**
 * ADEV-1187: on an iPad in landscape, tapping the list chip in task details replaced the
 * whole page with the error screen. The list editor is the field that focuses a text box,
 * which raises the keyboard (a stand-in one: utils/ipad-keyboard.ts).
 */
test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, userAgent: IPAD_USER_AGENT })

test('tapping the list chip on an iPad in landscape keeps the page', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => {
    // The shared CI server rate-limits bursts (429); that is noise, not the crash.
    if (m.type() === 'error' && !/status of 429/.test(m.text())) errors.push(`console: ${m.text()}`)
  })
  await fakeIPadKeyboard(page)

  const list = await freshList(request, 'Landscape lists')
  await seedTask(request, [list.id], 'Landscape task')
  await gotoWithRetry(page, `/lists/${list.id}`)
  await row(page, 'Landscape task').click()
  await expect(page.getByTestId('task-detail-title')).toHaveText('Landscape task')

  await detail(page).getByText(list.name).first().click()
  await expect(page.getByPlaceholder(/search lists/i)).toBeVisible()
  // The field must sit above the keys. A panel that runs under them leaves iOS scrolling the
  // document to reveal the field while the shell scrolls it back to the top, forever.
  const panel = page.locator('[data-task-panel-desktop]')
  const panelBottom = () => panel.evaluate((el) => el.getBoundingClientRect().bottom)
  await expect.poll(panelBottom, { message: 'details panel moves above the keyboard' }).toBeLessThanOrEqual(820 - KEYBOARD_HEIGHT)
  await settled(panel, 'the details panel')
  expect(await panelBottom(), 'details panel stays above the keyboard').toBeLessThanOrEqual(820 - KEYBOARD_HEIGHT)
  // ADEV-1201: the comment bar steps aside so the list choices have the room.
  await expect(page.getByTestId('comment-composer-card')).toBeHidden()
  await expect(page.getByText(/couldn.t load/i)).toHaveCount(0)
  expect(errors).toEqual([])
})
