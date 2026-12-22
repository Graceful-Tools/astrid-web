import { test, expect, devices } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { freshList, listTasks, row, seedTask } from './utils/v1-seed'

test.use({ ...devices['Pixel 5'] })

/**
 * A task row's one swipe at phone size (ADEV-1089): trailing Delete, from core's `rowSwipe` rule
 * and its `gesture.swipe-*` distances (min 20, commit 80). Real touch events through CDP, so the
 * browser's own scroll-versus-swipe decision (touch-action: pan-y) is part of what is tested.
 */

type Point = { x: number; y: number }

async function touch(page: Page, from: Point, to: Point, options: { release?: boolean; steps?: number } = {}) {
  const { release = true, steps = 12 } = options
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] })
  for (let step = 1; step <= steps; step += 1) {
    const point = { x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] })
    await page.waitForTimeout(25)
  }
  if (release) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  return cdp
}

async function centre(locator: Locator): Promise<Point & { width: number }> {
  // The swipe layer loads on demand and claims the vertical pan once it is there.
  await expect(locator).toHaveCSS('touch-action', 'pan-y')
  const box = await locator.boundingBox()
  expect(box, 'row should have a box').toBeTruthy()
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2, width: box!.width }
}

test.describe('Task row swipe on a phone (ADEV-1089)', () => {
  test('a full swipe left deletes the task', async ({ page, request }) => {
    const list = await freshList(request, 'Swipe delete')
    const task = await seedTask(request, [list.id], `Swipe me away ${Date.now()}`)
    await gotoWithRetry(page, `/lists/${list.id}`)
    const target = row(page, task.title)
    const { x, y } = await centre(target)

    await touch(page, { x: x + 100, y }, { x: x - 150, y })

    await expect(row(page, task.title)).toHaveCount(0)
    await expect.poll(async () => (await listTasks(request, list.id)).some((t) => t.id === task.id)).toBe(false)
  })

  test('a short swipe reveals Delete; tapping it deletes', async ({ page, request }) => {
    const list = await freshList(request, 'Swipe reveal')
    const task = await seedTask(request, [list.id], `Reveal me ${Date.now()}`)
    await gotoWithRetry(page, `/lists/${list.id}`)
    const { x, y } = await centre(row(page, task.title))

    await touch(page, { x: x + 40, y }, { x: x - 10, y }) // 50px: past min (20), short of commit (80)

    const action = page.getByTestId('row-swipe-action')
    await expect(action).toBeVisible()
    await expect(row(page, task.title)).toHaveAttribute('data-swipe-open', 'true')
    // The "look at it" evidence (docs/FIXALL_WEB.md); the run's agent attaches it to the task.
    await page.waitForTimeout(600) // let the row finish settling
    await page.screenshot({ path: '.agent-output/ui-shots/row-swipe-revealed-phone.png' })
    // Nothing was deleted by revealing.
    expect((await listTasks(request, list.id)).some((t) => t.id === task.id)).toBe(true)

    await action.tap()
    await expect.poll(async () => (await listTasks(request, list.id)).some((t) => t.id === task.id)).toBe(false)
  })

  test('cancelling mid-swipe springs back and keeps the task', async ({ page, request }) => {
    const list = await freshList(request, 'Swipe cancel')
    const task = await seedTask(request, [list.id], `Keep me ${Date.now()}`)
    await gotoWithRetry(page, `/lists/${list.id}`)
    const target = row(page, task.title)
    const { x, y } = await centre(target)

    const cdp = await touch(page, { x: x + 100, y }, { x: x - 150, y }, { release: false })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })

    await expect(target).not.toHaveAttribute('data-swipe-open')
    await expect(target.getByTestId('row-swipe-action')).toBeHidden()
    await expect.poll(async () => (await target.boundingBox())?.x).toBeGreaterThanOrEqual(0)
    expect((await listTasks(request, list.id)).some((t) => t.id === task.id)).toBe(true)
  })

  test('a vertical drag on a row still scrolls the list and deletes nothing', async ({ page, request }) => {
    const list = await freshList(request, 'Swipe scroll')
    const stamp = Date.now()
    for (let i = 0; i < 30; i += 1) await seedTask(request, [list.id], `Scroll row ${stamp} ${i}`)
    await gotoWithRetry(page, `/lists/${list.id}`)
    const first = row(page, `Scroll row ${stamp} 0`)
    const { x, y } = await centre(first)
    const before = await first.boundingBox()

    // Mostly up, a little left: a scroll, not a swipe.
    await touch(page, { x, y }, { x: x - 12, y: y - 300 })

    await expect.poll(async () => (await first.boundingBox())?.y ?? -9999).toBeLessThan((before?.y ?? 0) - 50)
    await expect(first).not.toHaveAttribute('data-swipe-open')
    await expect(first.getByTestId('row-swipe-action')).toBeHidden()
    expect((await listTasks(request, list.id)).length).toBe(30)
  })
})
