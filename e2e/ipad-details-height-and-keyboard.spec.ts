import { test, expect } from '@playwright/test'
import type { Locator, Page, TestInfo } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { detail, freshList, postJson, row, seedTask } from './utils/v1-seed'
import { IPAD_USER_AGENT, KEYBOARD_HEIGHT, fakeIPadKeyboard } from './utils/ipad-keyboard'

/**
 * ADEV-1276: task details run the height of the screen, as in the iPad app, and the field being
 * typed in (add a comment, add a task) stays above the iPad keyboard on every surface.
 */
test.use({ hasTouch: true, userAgent: IPAD_USER_AGENT })

const SIZES = {
  landscape: { width: 1180, height: 820 },
  portrait: { width: 820, height: 1180 },
  // An iPad app window in Split View: the phone's layout, the iPad's overlaying keyboard.
  split: { width: 400, height: 1180 },
}

async function shoot(page: Page, testInfo: TestInfo, name: string) {
  await testInfo.attach(name, { body: await page.screenshot({ path: testInfo.outputPath(`${name}.png`) }), contentType: 'image/png' })
}

/** The field takes text, and the whole of it is between the top of the screen and the keys. */
async function typeAboveKeyboard(page: Page, field: Locator, text: string) {
  await field.click()
  await field.pressSequentially(text)
  await expect(field).toHaveValue(text)
  await expectAboveKeyboard(page, field)
}

async function expectAboveKeyboard(page: Page, field: Locator) {
  const keys = page.viewportSize()!.height - KEYBOARD_HEIGHT
  await expect.poll(async () => {
    const box = await field.boundingBox()
    return box ? box.y >= 0 && box.y + box.height <= keys : false
  }, { message: `the field stays above the keyboard, whose top is at ${keys}` }).toBe(true)
}

/** The same details opened to full screen (a phone-width window already is) keep the field in reach. */
async function expectAboveKeyboardInFullScreen(page: Page) {
  const fullScreen = detail(page).getByRole('button', { name: 'Full screen', exact: true })
  if ((await fullScreen.count()) === 0) return
  await fullScreen.click()
  await expect(detail(page)).toHaveAttribute('data-fullscreen', 'true')
  await expect.poll(async () => (await detail(page).boundingBox())?.y).toBe(0)
  await commentField(page).click()
  await expectAboveKeyboard(page, commentField(page))
}

const commentField =(page: Page) => page.getByTestId('comment-composer-card').locator('textarea, input:not([type="file"])').first()

for (const [name, viewport] of Object.entries(SIZES)) {
  test.describe(`iPad ${name}`, () => {
    test.use({ viewport })

    test('list: details use the full height, and a comment is typed above the keyboard (ADEV-1276)', async ({ page, request }, testInfo) => {
      await fakeIPadKeyboard(page)
      const list = await freshList(request, 'Tall details')
      await seedTask(request, [list.id], 'Tall task')
      await gotoWithRetry(page, `/lists/${list.id}`)
      await row(page, 'Tall task').click()
      await expect(detail(page)).toBeVisible()
      await page.waitForTimeout(600)
      await shoot(page, testInfo, `${name}-list-details`)
      const box = (await detail(page).boundingBox())!
      expect.soft(box.y, 'gap above the details').toBeLessThanOrEqual(name === 'portrait' ? 80 : 12)
      expect.soft(viewport.height - box.y - box.height, 'gap below the details').toBeLessThanOrEqual(12)
      await typeAboveKeyboard(page, commentField(page), 'Hello there')
      await shoot(page, testInfo, `${name}-list-comment-keyboard`)
      await expectAboveKeyboardInFullScreen(page)
    })

    test('list: a task is typed above the keyboard (ADEV-1276)', async ({ page, request }, testInfo) => {
      await fakeIPadKeyboard(page)
      const list = await freshList(request, 'Tall add')
      await gotoWithRetry(page, `/lists/${list.id}`)
      const field = page.getByPlaceholder(/^Add (a )?task/i).locator('visible=true').first()
      await typeAboveKeyboard(page, field, 'New one')
      await shoot(page, testInfo, `${name}-list-add-keyboard`)
    })

    test('board: a comment and a task are typed above the keyboard (ADEV-1276)', async ({ page, request }, testInfo) => {
      await fakeIPadKeyboard(page)
      const list = await freshList(request, 'Tall board')
      const task = await seedTask(request, [list.id], 'Tall card')
      await postJson(request, '/api/v1/projects/from-list', { listId: list.id })
      await gotoWithRetry(page, `/lists/${list.id}`)
      const board = page.getByTestId('project-status-board')
      const rotator = page.getByTestId('header-view-rotator').first()
      await expect(rotator).toBeVisible()
      for (let step = 0; step < 3 && (await rotator.getAttribute('data-current')) !== 'board'; step++) {
        const current = await rotator.getAttribute('data-current')
        await rotator.click()
        await expect(rotator).not.toHaveAttribute('data-current', current ?? '')
      }
      await expect(board).toBeVisible()

      const add = board.locator('[data-testid^="status-add-"]').locator('textarea, input').first()
      await typeAboveKeyboard(page, add, 'New card')
      await shoot(page, testInfo, `${name}-board-add-keyboard`)

      await gotoWithRetry(page, `/lists/${list.id}`)
      await board.locator(`[data-task-id="${task.id}"]`).getByText('Tall card').click()
      await expect(detail(page)).toBeVisible()
      await page.waitForTimeout(600)
      await shoot(page, testInfo, `${name}-board-details`)
      const box = (await detail(page).boundingBox())!
      expect.soft(viewport.height - box.y - box.height, 'gap below the details').toBeLessThanOrEqual(12)
      await typeAboveKeyboard(page, commentField(page), 'Hello board')
      await shoot(page, testInfo, `${name}-board-comment-keyboard`)
      await expectAboveKeyboardInFullScreen(page)
    })
  })
}

test.describe('desktop', () => {
  test.use({ hasTouch: false, userAgent: undefined, viewport: { width: 1440, height: 900 } })

  test('list: details use the full height (ADEV-1276)', async ({ page, request }, testInfo) => {
    const list = await freshList(request, 'Tall desktop')
    await seedTask(request, [list.id], 'Tall task')
    await gotoWithRetry(page, `/lists/${list.id}`)
    await row(page, 'Tall task').click()
    await expect(detail(page)).toBeVisible()
    await page.waitForTimeout(600)
    await shoot(page, testInfo, 'desktop-list-details')
    const box = (await detail(page).boundingBox())!
    expect.soft(box.y).toBeLessThanOrEqual(12)
    expect.soft(900 - box.y - box.height).toBeLessThanOrEqual(12)
  })
})
