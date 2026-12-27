/**
 * Panel slide animations, arrow positioning, and the dim-overlay dismiss, for
 * the task detail panel and the settings detail panel (which share
 * usePanelArrowPosition and useSlideCloseAnimation).
 *
 * Revived signed in (AWTD-1425). It used to read whatever tasks the account
 * had, sleep, check the closing class once, and return early — passing — when
 * a selector found nothing, so a green run could have tested nothing. Each
 * test now seeds its own list, and the closing animation is recorded by a
 * MutationObserver installed before the close, so a 300ms class is not a race.
 */

import { test, expect } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'

const DESKTOP_VIEWPORT = { width: 1440, height: 900 } // 3-column
const MOBILE_VIEWPORT = { width: 390, height: 844 } // 1-column

async function seededList(request: APIRequestContext): Promise<{ listId: string; title: string }> {
  const listResponse = await request.post('/api/v1/lists', { data: { name: `Panels ${Date.now()}`, privacy: 'PRIVATE' } })
  expect(listResponse.ok(), await listResponse.text()).toBeTruthy()
  const listId = ((await listResponse.json()) as { list: { id: string } }).list.id
  const title = `Panel task ${Date.now()}`
  const taskResponse = await request.post('/api/v1/tasks', { data: { title, listIds: [listId] } })
  expect(taskResponse.ok(), await taskResponse.text()).toBeTruthy()
  return { listId, title }
}

const row = (page: Page, title: string) => page.locator('[data-task-id]').filter({ hasText: title })

/** Start recording whether any desktop panel gets the closing class. */
async function watchForAnimateOut(page: Page) {
  await page.evaluate(`
    window.__sawAnimateOut = false;
    new MutationObserver(() => {
      if (document.querySelector('.task-panel-desktop.task-panel-animate-out')) window.__sawAnimateOut = true;
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'], childList: true });
  `)
}
const sawAnimateOut = (page: Page) => page.evaluate('window.__sawAnimateOut') as Promise<boolean>

test.describe('Task detail panel arrow + slide animation', () => {
  test('desktop: the arrow points at the selected row', async ({ page, request }) => {
    await page.setViewportSize(DESKTOP_VIEWPORT)
    const { listId, title } = await seededList(request)
    await gotoWithRetry(page, `/lists/${listId}`)

    await row(page, title).click()
    await expect(page.locator('.task-panel-desktop')).toBeVisible()
    const arrow = page.locator('.task-panel-arrow:visible').first()
    await expect(arrow).toBeVisible()

    // The arrow's middle comes to sit within the row it points at. Polled, because the arrow
    // slides there from its default height (the `top` transition), so one read can catch it on
    // the way (ADEV-1291).
    await expect
      .poll(async () => {
        const rowBox = await row(page, title).boundingBox()
        const arrowBox = await arrow.boundingBox()
        if (!rowBox || !arrowBox) return Infinity
        const arrowMiddle = arrowBox.y + arrowBox.height / 2
        return Math.max(rowBox.y - arrowMiddle, arrowMiddle - (rowBox.y + rowBox.height))
      }, { message: "pixels from the arrow's middle to the selected row" })
      .toBeLessThanOrEqual(4)
  })

  test('desktop: closing animates out, then removes the panel', async ({ page, request }) => {
    await page.setViewportSize(DESKTOP_VIEWPORT)
    const { listId, title } = await seededList(request)
    await gotoWithRetry(page, `/lists/${listId}`)

    await row(page, title).click()
    await expect(page.locator('.task-panel-desktop')).toBeVisible()

    await watchForAnimateOut(page)
    await row(page, title).click() // the same row again closes it
    await expect(page.locator('.task-panel-desktop')).toHaveCount(0)
    expect(await sawAnimateOut(page)).toBe(true)
  })

  test('mobile: a task opens full screen, without an arrow', async ({ page, request }) => {
    await page.setViewportSize(MOBILE_VIEWPORT)
    const { listId, title } = await seededList(request)
    await gotoWithRetry(page, `/lists/${listId}`)

    await row(page, title).click()
    await expect(page.locator('.task-panel-mobile')).toBeVisible()
    await expect(page.locator('.task-panel-arrow:visible')).toHaveCount(0)
  })
})

// ADEV-1087: list → task pushes in on core's nav-push timing and a swipe from the left edge pops it
// on nav-pop. A touch context, so the edge swipe is tracked (it follows `(pointer: coarse)`).
test.describe('Phone and tablet navigation push and pop (ADEV-1087)', () => {
  test.use({ hasTouch: true, isMobile: true })

  // A tablet (820px, two columns) keeps the list beside a pane, so it has no full-screen push to pop.
  test('tablet: a task opens in the pane beside the list and closes again', async ({ page, request }) => {
    await page.setViewportSize({ width: 820, height: 1180 })
    const { listId, title } = await seededList(request)
    await gotoWithRetry(page, `/lists/${listId}`)

    await row(page, title).click()
    await expect(page.locator('.task-panel-desktop')).toBeVisible()
    await expect(page.locator('.task-panel-mobile')).toHaveCount(0)
    await row(page, title).click()
    await expect(page.locator('.task-panel-desktop')).toHaveCount(0)
  })

  for (const { name, viewport } of [{ name: 'phone', viewport: MOBILE_VIEWPORT }]) {
    test(`${name}: a task pushes in, and an edge swipe pops it back to the list`, async ({ page, request }) => {
      await page.setViewportSize(viewport)
      const { listId, title } = await seededList(request)
      await gotoWithRetry(page, `/lists/${listId}`)

      await row(page, title).click()
      const panel = page.locator('.task-panel-mobile')
      await expect(panel).toBeVisible()
      await expect(panel).toHaveClass(/task-panel-mobile-open/)
      // nav-push-ms = 400, nav-pop-ms = 290 (packages/astrid-design/tokens.resolved.json)
      await expect.poll(() => panel.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0.4s')

      // From the left edge, past half the width: the pop rule.
      await page.evaluate(`(() => {
        const target = document.querySelector('.task-panel-mobile [data-task-detail-panel]');
        const fire = (type, x) => {
          const touch = new Touch({ identifier: 1, target, clientX: x, clientY: 300 });
          target.dispatchEvent(new TouchEvent(type, {
            bubbles: true, cancelable: true,
            touches: type === 'touchend' ? [] : [touch], changedTouches: [touch],
          }));
        };
        fire('touchstart', 4);
        fire('touchmove', window.innerWidth * 0.7);
        fire('touchend', window.innerWidth * 0.7);
      })()`)
      await expect(panel).toHaveCount(0)
      await expect(row(page, title)).toBeVisible()
    })
  }
})

test.describe('Settings detail panel arrow + slide animation', () => {
  test('desktop: a settings page opens with its arrow, and closing it again animates out', async ({ page }) => {
    await page.setViewportSize(DESKTOP_VIEWPORT)
    await gotoWithRetry(page, '/settings')

    const card = page.locator('[data-settings-page]').first()
    await expect(card).toBeVisible()
    await card.click()
    await expect(page.locator('[data-task-detail-panel]')).toBeVisible()
    await expect(page.locator('.task-panel-arrow:visible').first()).toBeVisible()

    await watchForAnimateOut(page)
    await card.click()
    await expect(page.locator('[data-task-detail-panel]')).toHaveCount(0)
    expect(await sawAnimateOut(page)).toBe(true)
  })
})

test.describe('Dim-overlay dismiss handler', () => {
  test('desktop: clicking the dimmed chat pane while a task is open closes the task', async ({ page, request }) => {
    await page.setViewportSize(DESKTOP_VIEWPORT)
    const { listId, title } = await seededList(request)
    await gotoWithRetry(page, `/lists/${listId}`)

    await row(page, title).click()
    await expect(page.locator('.task-panel-desktop')).toBeVisible()
    const dimmer = page.getByTestId('chat-pane-dimmer')
    await expect(dimmer).toBeVisible()
    // The task panel can overlap the dimmed pane (it covered its middle on
    // CI's runner), so click the middle of the part left uncovered, as a user would.
    const dim = (await dimmer.boundingBox())!
    const panel = (await page.locator('.task-panel-desktop').boundingBox())!
    const clearFrom = Math.max(dim.x, panel.x + panel.width)
    expect(clearFrom, 'the task panel covers the whole dimmed pane').toBeLessThan(dim.x + dim.width - 8)
    await page.mouse.click((clearFrom + dim.x + dim.width) / 2, dim.y + dim.height / 2)
    await expect(page.locator('.task-panel-desktop')).toHaveCount(0)
  })
  // No settings counterpart: the settings view has no chat pane to dim.
})
