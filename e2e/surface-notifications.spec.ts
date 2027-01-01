/** The notifications list, on a desktop, an iPad and a phone (ADEV-1432). */
import { test, expect } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { settled } from './utils/settled'

test.describe('the notifications list', () => {
  // The app's service worker answers these fetches itself, out of page.route's reach.
  test.use({ serviceWorkers: 'block' })

  test('reads like comments: their text size, the title on up to two lines, the time under it, and room (ADEV-1432)', async ({ page }, testInfo) => {
    const kinds = ['commented', 'replied', 'mentioned', 'assigned', 'status_changed', 'completed', 'agent_quiet', 'commented']
    const long = 'Plan the summer trip with everyone, book the trains, and ask the neighbours about feeding the cat while the house is empty'
    await page.route(/\/api\/v1\/notifications/, route => route.fulfill({
      json: {
        unreadCount: 2,
        notifications: kinds.map((kind, i) => ({
          id: `matrix-${i}`, kind, readAt: i < 2 ? null : '2026-12-28T12:00:00.000Z', createdAt: '2026-12-28T12:00:00.000Z',
          actor: { id: 'matrix-sam', name: 'Sam Rivera' },
          title: 'Comment from Sam Rivera', body: `MTX-${i + 1} · ${i === 0 ? long : 'Water the plants'}`,
          task: { id: `matrix-task-${i}`, identifier: `MTX-${i + 1}`, title: i === 0 ? long : 'Water the plants', completed: false },
        })),
      },
    }))
    await gotoWithRetry(page, '/')
    const bell = page.getByTitle('Notifications').locator('visible=true').first()
    const menu = page.locator('[data-hamburger-button]').locator('visible=true').first()
    await expect(bell.or(menu).first()).toBeVisible()
    if (await menu.count()) await menu.click()
    await bell.click()

    const popover = page.getByRole('dialog').filter({ hasText: 'Mark all read' })
    const rows = popover.getByRole('link')
    await expect(rows).toHaveCount(kinds.length)
    await settled(popover, 'the notifications popover') // the popover zooms in; measure it settled
    await page.screenshot({ path: testInfo.outputPath('notifications.png') })

    const measured = await rows.first().evaluate(link => {
      const style = getComputedStyle(link)
      return {
        body: getComputedStyle(document.documentElement).getPropertyValue('--astrid-type-comfortable-body-size').trim(),
        padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
        lines: Array.from(link.querySelectorAll('div')).filter(el => !el.children.length).map(el => {
          const box = el.getBoundingClientRect()
          const text = getComputedStyle(el)
          return { size: text.fontSize, top: box.top, bottom: box.bottom, tall: Math.round(box.height / parseFloat(text.lineHeight)) }
        }),
      }
    })
    const [what, title, time] = measured.lines
    expect([what.size, title.size], 'the size a task comment is drawn at').toEqual([measured.body, measured.body])
    expect(title.tall, 'a long title takes two lines, and no more').toBe(2)
    expect(time.top, 'the time is under the title').toBeGreaterThanOrEqual(title.bottom)
    expect(measured.padding).toEqual(['16px', '20px', '16px', '20px'])

    const insideScreen = async () => {
      const box = (await popover.boundingBox())!
      const screen = page.viewportSize()!
      return box.x >= 0 && box.y >= 0 && box.x + box.width <= screen.width && box.y + box.height <= screen.height
    }
    expect(await insideScreen()).toBe(true)
    await expect(rows.nth(4), 'about five rows show').toBeInViewport({ ratio: 0.5 })

    // A short screen: the list gives way and scrolls, so its last row can still be reached.
    await page.setViewportSize({ width: page.viewportSize()!.width, height: 480 })
    await expect.poll(insideScreen).toBe(true)
    await rows.last().scrollIntoViewIfNeeded()
    await expect(rows.last()).toBeInViewport({ ratio: 0.9 })
  })
})
