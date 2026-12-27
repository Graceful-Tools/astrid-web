import { test, expect } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { freshList, postJson, seedTask } from './utils/v1-seed'

/**
 * ADEV-1333: someone else's public board, opened by its link. It drew nothing under the title,
 * because the board looked for its project only in the viewer's own lists.
 */

/** A public list with a board and one Ready card, owned by the seat behind `request`. */
async function publicBoard(request: APIRequestContext) {
  const list = await freshList(request, 'Foreign board', 'PUBLIC')
  await postJson(request, '/api/v1/projects/from-list', { listId: list.id })
  const task = await seedTask(request, [list.id], `Public card ${Date.now()}`, { statusRole: 'ready' })
  return { list, task }
}

test("someone else's public board says its tasks did not load, and Retry draws them (ADEV-1333, ADEV-1332)", async ({ browser, request }) => {
  // The app's service worker answers these fetches itself, out of page.route's reach.
  const outsider = await browser.newContext({ storageState: '.auth/outsider.json', serviceWorkers: 'block' })
  try {
    const page = await outsider.newPage()
    const { list, task } = await publicBoard(request)
    // Only this list's own read fails, and the global one never carries its rows.
    let failing = true
    await page.route(/\/api\/v1\/tasks\?/, async route => {
      if (new URL(route.request().url()).searchParams.get('listId') === list.id) {
        return failing ? route.fulfill({ status: 500, json: { error: 'down' } }) : route.fallback()
      }
      const response = await route.fetch()
      const body = (await response.json()) as { tasks?: Array<{ id: string }> }
      return route.fulfill({ response, json: { ...body, tasks: body.tasks?.filter(t => t.id !== task.id) } })
    })
    await gotoWithRetry(page, `/lists/${list.id}`)
    await page.getByTestId('header-view-rotator').click()
    const area = page.locator('#task_list_area')
    await expect(area).toContainText("I couldn't load your tasks. Check your connection and try again.")
    await expect(area.locator('.board-column')).toHaveCount(0)

    failing = false
    await area.getByRole('button', { name: 'Retry' }).click()
    await expect(area.getByTestId(`status-card-${task.id}`)).toBeVisible()
  } finally {
    await outsider.close()
  }
})

/** Phone and tablet open a list on its board; desktop opens the list, one press away. */
async function showBoard(page: Page, desktop: boolean) {
  const board = page.getByTestId('project-status-board')
  if (desktop) await page.getByTestId('header-view-rotator').click()
  await expect(board).toBeVisible()
  return board
}

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['ipad', { width: 1024, height: 768 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test.describe(`someone else's public board on ${name} (ADEV-1333)`, () => {
    test('shows its cards read-only, and a card opens', async ({ browser, request }, testInfo) => {
      const outsider = await browser.newContext({ storageState: '.auth/outsider.json', viewport, hasTouch: name !== 'desktop' })
      try {
        const page = await outsider.newPage()
        const { list, task } = await publicBoard(request)
        await gotoWithRetry(page, `/lists/${list.id}`)
        const board = await showBoard(page, name === 'desktop')
        const card = board.getByTestId('status-column-ready').getByTestId(`status-card-${task.id}`)
        await expect(card).toContainText(task.title)
        await expect(card).toHaveAttribute('draggable', 'false')
        await expect(board.getByRole('textbox')).toHaveCount(0)
        // Copy stands where the status and complete controls would be.
        await expect(card.getByRole('button')).toHaveCount(1)
        await expect(card.getByRole('button', { name: /copy/i })).toBeVisible()
        await card.scrollIntoViewIfNeeded()
        await page.screenshot({ path: testInfo.outputPath(`public-board-${name}.png`) })

        await card.getByText(task.title).click()
        await expect(page.locator('[data-task-detail-panel]')).toContainText(task.title)
      } finally {
        await outsider.close()
      }
    })
  })
}
