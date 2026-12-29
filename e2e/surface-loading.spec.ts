/**
 * Each centre surface with nothing to draw, on a desktop, an iPad and a phone (ADEV-982): its tasks
 * did not load, or it has none.
 */
import { test, expect } from '@playwright/test'
import { SURFACES } from './utils/surface-matrix'
import { barId, isBoard, open, seed } from './utils/surface-fixtures'

test.describe('tasks that do not load', () => {
  // The app's service worker answers these fetches itself, out of page.route's reach.
  test.use({ serviceWorkers: 'block' })

  for (const surface of SURFACES) {
    test(`${surface}: one message with Retry, never an empty surface, then the task (ADEV-1332)`, async ({ page, request }) => {
      const s = await seed(request, surface)
      const tasksRead = /\/api\/v1\/tasks(\?|$)/
      await page.route(tasksRead, route => route.abort())
      await open(page, s)

      const failed = page.getByText("I couldn't load your tasks. Check your connection and try again.")
      await expect(failed).toHaveCount(1)
      const retry = page.getByRole('button', { name: 'Retry', exact: true })
      await expect(retry).toHaveCount(1)
      await expect(page.locator('.board-column')).toHaveCount(0)

      await page.unroute(tasksRead)
      await retry.click()
      await expect(failed).toHaveCount(0)
      await expect(page.getByText(s.taskTitle).locator('visible=true').first()).toBeVisible()
      if (isBoard(surface)) await expect(page.getByTestId(barId(s, 'ready'))).toBeAttached()
    })
  }
})

test.describe('the empty state\'s speech bubble', () => {
  for (const surface of ['list', 'list-board', 'project-board'] as const) {
    test(`its tail is one shape at the bubble's middle, on the ${surface} (ADEV-1360)`, async ({ page, request }, testInfo) => {
      const s = await seed(request, surface)
      // A plain list has to be empty to show it; a board's other columns already are.
      if (surface === 'list') expect((await request.delete(`/api/v1/tasks/${s.taskId}`)).ok()).toBe(true)
      await open(page, s)
      const area = surface === 'list' ? page.locator('#task_list_area') : page.getByTestId(surface === 'project-board' ? 'project-board' : 'project-status-board')
      const messages = area.getByTestId('empty-state').locator('p.empty-state-message')
      await expect(messages.first()).toBeVisible()
      await messages.first().scrollIntoViewIfNeeded()
      const measured = await messages.evaluateAll(all => all.map(message => {
        const middle = (el: Element) => {
          const box = el.getBoundingClientRect()
          return box.top + box.height / 2
        }
        const bubble = message.parentElement as HTMLElement
        const pieces = Array.from(bubble.querySelectorAll(':scope > [aria-hidden="true"]'))
        return pieces.map(piece => Math.round((middle(piece) - middle(bubble)) * 10) / 10)
      }))
      await page.screenshot({ path: testInfo.outputPath('empty-state.png'), animations: 'disabled' })
      expect(measured.length).toBeGreaterThan(0)
      for (const offsets of measured) {
        expect(offsets, 'the outline and the fill').toHaveLength(2)
        expect(offsets.filter(px => Math.abs(px) > 0.5), `px from the bubble's middle: ${offsets.join(', ')}`).toEqual([])
      }
    })
  }
})
