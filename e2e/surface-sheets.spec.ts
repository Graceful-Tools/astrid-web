/**
 * Sheets and settings bodies, on a desktop, an iPad and a phone (ADEV-982). The bug it would have
 * caught: a settings modal that would not scroll on an iPad.
 */
import { test, expect } from '@playwright/test'
import type { ElementHandle } from '@playwright/test'
import { funnel, gear, open, seed } from './utils/surface-fixtures'
import { freshList } from './utils/v1-seed'

test.describe('panes and settings', () => {
  // The one bottom sheet (ADEV-1088): Sort & Filters on a project is a sheet on every device.
  test('a sheet opens with a translucent backdrop, drags down to dismiss and closes on a backdrop tap (ADEV-1088)', async ({ page, request }) => {
    const s = await seed(request, 'project-board')
    await open(page, s)
    const sheetCard = page.getByTestId('settings-modal-card')
    const backdrop = page.getByTestId('settings-modal-card-backdrop')

    await funnel(page).click()
    await expect(sheetCard).toBeVisible()
    const dim = Number(await backdrop.evaluate(el => getComputedStyle(el).opacity))
    expect(dim, 'the backdrop must be visibly translucent, not solid or absent').toBeGreaterThan(0)
    expect(dim).toBeLessThan(0.5)

    // Drag the handle down past half the sheet's height.
    const handle = page.getByTestId('settings-modal-card-handle')
    const hb = (await handle.boundingBox())!
    const height = (await sheetCard.boundingBox())!.height
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
    await page.mouse.down()
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 + height * 0.7, { steps: 8 })
    await page.mouse.up()
    await expect(sheetCard).toHaveCount(0)

    // And a tap on the backdrop, above the sheet.
    await funnel(page).click()
    await expect(sheetCard).toBeVisible()
    await page.mouse.click(5, 5)
    await expect(sheetCard).toHaveCount(0)
  })

  for (const surface of ['list', 'project-board'] as const) {
    test(`${surface} settings scroll by touch (ADEV-982)`, async ({ page, request }) => {
      const s = await seed(request, surface)
      // Short enough that no settings body fits, so the body has to scroll.
      const viewport = page.viewportSize()!
      await page.setViewportSize({ width: viewport.width, height: 420 })
      await open(page, s)
      await gear(page).click()
      const card = page.getByTestId('settings-modal-card').or(page.getByTestId('project-settings-dialog')).first()
      await expect(card).toBeVisible()

      const scroller = await card.evaluateHandle(root => {
        const candidates = [root, ...root.querySelectorAll<HTMLElement>('*')]
        return candidates.find(el => {
          const overflow = getComputedStyle(el).overflowY
          return (overflow === 'auto' || overflow === 'scroll') && el.scrollHeight > el.clientHeight + 20
        }) ?? null
      })
      const element = scroller.asElement() as ElementHandle<HTMLElement> | null
      expect(element, 'the settings body has nothing to scroll at 420px tall').not.toBeNull()
      const box = (await element!.boundingBox())!
      // A finger drag, as a touch screen sends it (a wheel or scrollTo would scroll a body no finger can).
      const client = await page.context().newCDPSession(page)
      const x = Math.round(box.x + box.width / 2)
      const y = Math.round(box.y + box.height / 2)
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      for (let step = 1; step <= 10; step++) {
        await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - step * 15 }] })
      }
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect.poll(() => element!.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    })
  }

  // The suite above opens a project of one list, whose gear is that list's settings. A project of
  // several lists has its own settings, and those held a scroller inside a scroller, so a finger on an
  // iPad could move the outer one, which had nothing to show, and never reach "Add a list".
  test('a drag from the top of project settings reaches the last control (ADEV-1677)', async ({ page, request }) => {
    const s = await seed(request, 'project-board')
    for (let extra = 0; extra < 10; extra++) {
      const list = await freshList(request, `Grouped ${extra}`)
      const moved = await request.put(`/api/v1/lists/${list.id}`, { data: { projectId: s.projectId } })
      expect(moved.ok(), `list ${extra} joins the project`).toBe(true)
    }
    await freshList(request, 'Addable')
    // The window of the report: an iPad on its side under the browser's bars.
    await page.setViewportSize({ width: page.viewportSize()!.width, height: 680 })
    await open(page, s)
    await gear(page).click()
    // This account has project people on, so settings open on Members (ADEV-1632).
    await page.getByTestId('project-settings-dialog').getByRole('tab', { name: 'Admin', exact: true }).click()
    await expect(page.getByTestId('project-settings-name')).toBeVisible()
    const add = page.getByTestId('project-settings-add-list')
    await expect(add).toBeAttached()

    // Every box around the last control that overflows, clipped ones included: a hidden control that
    // escapes the scroller makes the card behind it scroll too.
    const overflowing = await add.evaluate(el => {
      let count = 0
      for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
        if (getComputedStyle(box).overflowY !== 'visible' && box.scrollHeight > box.clientHeight + 1) count++
      }
      return count
    })
    expect(overflowing, 'one box scrolls, and only one').toBe(1)

    const client = await page.context().newCDPSession(page)
    const box = (await page.getByTestId('project-settings-name').boundingBox())!
    const x = Math.round(box.x + box.width / 2)
    const y = Math.round(box.y + box.height + 20)
    for (let drag = 0; drag < 4; drag++) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      for (let step = 1; step <= 10; step++) {
        await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - step * 12 }] })
      }
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    await expect(add).toBeInViewport({ ratio: 1 })
    // Save never scrolls away.
    await expect(page.getByTestId('project-settings-save')).toBeInViewport({ ratio: 1 })
  })
})
