import { test, expect } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { detail, freshList, row, seedTask } from './utils/v1-seed'

/**
 * ADEV-1187: on an iPad in landscape, tapping the list chip in task details replaced the
 * whole page with the error screen. The list editor is the field that focuses a text box,
 * which raises the keyboard; Playwright has no keyboard, so a stand-in visualViewport shrinks
 * by 420px when a text field takes focus, the way iPadOS reports it.
 */
test.use({
  viewport: { width: 1180, height: 820 },
  hasTouch: true,
  userAgent:
    'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
})

test('tapping the list chip on an iPad in landscape keeps the page', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => {
    // The shared CI server rate-limits bursts (429); that is noise, not the crash.
    if (m.type() === 'error' && !/status of 429/.test(m.text())) errors.push(`console: ${m.text()}`)
  })
  await page.addInitScript(() => {
    const listeners: Record<string, Array<() => void>> = {}
    let keyboard = 0
    const vv = {
      get height() { return window.innerHeight - keyboard },
      get width() { return window.innerWidth },
      offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, scale: 1,
      addEventListener(type: string, fn: () => void) { (listeners[type] ||= []).push(fn) },
      removeEventListener(type: string, fn: () => void) { listeners[type] = (listeners[type] || []).filter((f) => f !== fn) },
    }
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true })
    document.addEventListener('focusin', (e) => {
      const tag = (e.target as HTMLElement).tagName
      if (tag !== 'INPUT' && tag !== 'TEXTAREA') return
      keyboard = 420
      setTimeout(() => {
        // iOS also scrolls the document to bring the focused field above the keys.
        document.documentElement.scrollTop = 300
        ;(listeners.resize || []).forEach((f) => f())
        ;(listeners.scroll || []).forEach((f) => f())
      }, 50)
    })
  })

  const list = await freshList(request, 'Landscape lists')
  await seedTask(request, [list.id], 'Landscape task')
  await gotoWithRetry(page, `/lists/${list.id}`)
  await row(page, 'Landscape task').click()
  await expect(page.getByTestId('task-detail-title')).toHaveText('Landscape task')

  await detail(page).getByText(list.name).first().click()
  await expect(page.getByPlaceholder(/search lists/i)).toBeVisible()
  await page.waitForTimeout(1500)
  // The field must sit above the keys. A panel that runs under them leaves iOS scrolling the
  // document to reveal the field while the shell scrolls it back to the top, forever.
  const panelBottom = await page.locator('[data-task-panel-desktop]').evaluate((el) => el.getBoundingClientRect().bottom)
  expect(panelBottom, 'details panel stays above the keyboard').toBeLessThanOrEqual(820 - 420)
  // ADEV-1201: the comment bar steps aside so the list choices have the room.
  await expect(page.getByTestId('comment-composer-card')).toBeHidden()
  await expect(page.getByText(/couldn.t load/i)).toHaveCount(0)
  expect(errors).toEqual([])
})
