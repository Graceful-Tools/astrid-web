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
    if (m.type() === 'error' && !/status of 429/.test(m.text())) errors.push(`console: ${m.text()} (${m.location().url})`)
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

// ADEV-1187: the effect that closes the details while the list's name is edited re-ran on every
// render, each run rewriting the address; WebKit throws after 100 replaceState calls in 10s.
test('editing the list title with details open rewrites the address once', async ({ page, request }) => {
  type Recorded = { __rewrites: string[] }
  await page.addInitScript(() => {
    const w = window as unknown as Recorded
    w.__rewrites = []
    const orig = history.replaceState.bind(history)
    history.replaceState = (...args: Parameters<History['replaceState']>) => {
      w.__rewrites.push(String(args[2]))
      return orig(...args)
    }
  })
  const list = await freshList(request, 'Title lists')
  await seedTask(request, [list.id], 'Title task')
  await gotoWithRetry(page, `/lists/${list.id}`)
  await row(page, 'Title task').click()
  await expect(page.getByTestId('task-detail-title')).toHaveText('Title task')
  await page.evaluate(() => { (window as unknown as Recorded).__rewrites = [] })

  await page.locator('h1.desktop-list-title').first().click()
  await expect(page.locator('input.desktop-list-title')).toBeVisible()
  // The rewriting ran until the details had slid shut, so once they are gone the count is final.
  await expect(page.getByTestId('task-detail-title')).toHaveCount(0)
  const rewrites = await page.evaluate(() => (window as unknown as Recorded).__rewrites)
  // Closing writes the list's address twice: the app's call, then Next's router committing it.
  // The router commits in a later render, so its write for OPENING the task (`?task=`) can land
  // after the reset above on a busy machine. That one is not a rewrite by the close (ADEV-1574).
  const closing = rewrites.filter((url) => !url.includes('task='))
  expect(closing.length, `address rewrites after tapping the title: ${rewrites.join(', ')}`).toBeGreaterThan(0)
  expect(closing.length, `address rewrites after tapping the title: ${rewrites.join(', ')}`).toBeLessThanOrEqual(2)
  await expect(page.getByText(/couldn.t load/i)).toHaveCount(0)
})
