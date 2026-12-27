import { test, expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { OUTSIDER_EMAIL, addMember, detail, freshList, listTasks, row, seat, seedTask } from './utils/v1-seed'

/**
 * The empty-list state: Astrid with a message that fits the list (AWTD-1419).
 *
 * Rewrites the pre-AWTD-1338 empty-state spec, which had never run. Dropped
 * from it: the animation-class and dark-mode cases (CSS, not behaviour), and
 * the "featured list" case, which was a placeholder that asserted nothing — a
 * featured list is one of at most two suggested public lists in the sidebar,
 * which a test cannot pin. The copy is the en locale's emptyState.* keys.
 */

// Scoped to the task area: the message panel (ADEV-1174) shows its own Astrid empty state.
const emptyState = (page: Page) => page.locator('#task_list_area').getByTestId('empty-state')

/** The words drawn on more than one line. */
const splitWords = (message: Locator) => message.evaluate((p) => {
  const text = p.firstChild as Text
  return [...text.data.matchAll(/\S+/g)].filter((word) => {
    const range = document.createRange()
    range.setStart(text, word.index)
    range.setEnd(text, word.index + word[0].length)
    return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1
  }).map((word) => word[0])
})

const PERSONAL = 'Ready to capture your thoughts? Tap add a task to create your first task!'

test.describe('Empty list state (AWTD-1419)', () => {
  test('an empty list shows Astrid; the first task replaces it, deleting the last brings it back', async ({
    page,
    request,
  }) => {
    const list = await freshList(request, 'Empty')
    await gotoWithRetry(page, `/lists/${list.id}`)
    await expect(emptyState(page)).toContainText(PERSONAL)

    const title = `First task ${Date.now()}`
    const quickAdd = page.getByPlaceholder(/^Add (a )?task/i).first()
    await quickAdd.fill(title)
    await quickAdd.press('Enter')
    await expect(row(page, title)).toHaveCount(1)
    await expect(emptyState(page)).toHaveCount(0)
    await expect.poll(async () => (await listTasks(request, list.id)).map((t) => t.title)).toEqual([title])

    await row(page, title).click()
    await detail(page).getByRole('button', { name: 'Task actions' }).click()
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
    await page.getByTestId('task-delete-confirm').getByRole('button', { name: 'Delete', exact: true }).click()
    await expect.poll(async () => (await listTasks(request, list.id)).length).toBe(0)
    await expect(emptyState(page)).toContainText(PERSONAL)
  })

  test('a shared list and a public list each say so', async ({ page, request }) => {
    const shared = await freshList(request, 'Empty shared')
    await addMember(request, shared.id, OUTSIDER_EMAIL)
    await gotoWithRetry(page, `/lists/${shared.id}`)
    await expect(emptyState(page)).toContainText('Start collaborating! Add a task to get this shared list going.')

    const open = await freshList(request, 'Empty public', 'PUBLIC')
    await gotoWithRetry(page, `/lists/${open.id}`)
    await expect(emptyState(page)).toContainText(
      'Share your ideas with the world! Add tasks - anyone can see this public list.',
    )
  })

  test('nothing assigned and nothing due: My Tasks and the Today view say so', async ({ browser }) => {
    // The viewer seat is never given a task by any spec, so its My Tasks is
    // empty by construction; the owner's never is, in a shared test database.
    const viewer = await seat(browser, 'viewer.json')
    try {
      const page = await viewer.newPage()
      await gotoWithRetry(page, '/')
      await expect(page.getByRole('heading', { level: 1, name: 'My Tasks' })).toBeVisible()
      await expect(emptyState(page)).toContainText("You're all caught up! No tasks assigned to you right now. Time to relax!")

      // "d" jumps to the Today view (the "?" hotkey listing).
      await page.keyboard.press('d')
      await expect(emptyState(page)).toContainText('Nothing scheduled for today! Enjoy the free time, or add something new.')
    } finally {
      await viewer.close()
    }
  })

  test('a first load that fails says so, and Retry loads the tasks (ADEV-1328)', async ({ browser }) => {
    // The service worker fetches past page.route, so an outage can only be faked without it.
    const viewer = await browser.newContext({ storageState: '.auth/viewer.json', serviceWorkers: 'block' })
    try {
      const page = await viewer.newPage()
      const tasksRead = /\/api\/v1\/tasks(\?|$)/
      await page.route(tasksRead, (route) => route.abort())
      await gotoWithRetry(page, '/')
      await expect(emptyState(page)).toContainText("I couldn't load your tasks. Check your connection and try again.")
      await expect(emptyState(page)).not.toContainText('all caught up')

      const retry = emptyState(page).getByRole('button', { name: 'Retry' })
      await retry.click()
      await expect(emptyState(page)).toContainText("I couldn't load your tasks.")

      await page.unroute(tasksRead)
      await retry.click()
      await expect(emptyState(page)).toContainText("You're all caught up!")
    } finally {
      await viewer.close()
    }
  })

  test('a phone gives the bubble the iPhone app\'s room, so a long Russian word stays whole (ADEV-1347)', async ({ browser }) => {
    // Touch, not only narrow: the 160 art is the touch density's.
    const viewer = await browser.newContext({
      storageState: '.auth/viewer.json',
      serviceWorkers: 'block',
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    })
    try {
      const page = await viewer.newPage()
      await page.route(/\/api\/v1\/tasks(\?|$)/, (route) => route.abort())
      await gotoWithRetry(page, '/ru')
      const message = emptyState(page).locator('p').first()
      await expect(message).toContainText('Проверьте подключение')
      // 390 less 24 each side, the 160 art, the 12 gap and the bubble's 16 each side.
      expect(await message.evaluate((p) => p.getBoundingClientRect().width)).toBeCloseTo(138, 0)
      expect(await splitWords(message)).toEqual([])
    } finally {
      await viewer.close()
    }
  })

  test.describe('a public list whose tasks do not load (ADEV-1330)', () => {
    // The app's service worker answers these fetches itself, out of page.route's reach.
    test.use({ serviceWorkers: 'block' })

    test('says so and Retry loads them, instead of calling the list empty', async ({ browser, page, request }) => {
      const outsider = await seat(browser, 'outsider.json')
      try {
        const list = await freshList(outsider.request, 'Foreign public', 'PUBLIC')
        const task = await seedTask(outsider.request, [list.id], `Public task ${Date.now()}`)
        // Only this list's own read fails, and the global one never carries its rows.
        let failing = true
        await page.route(/\/api\/v1\/tasks\?/, async route => {
          const url = new URL(route.request().url())
          if (url.searchParams.get('listId') === list.id) {
            return failing ? route.fulfill({ status: 500, json: { error: 'down' } }) : route.fallback()
          }
          const response = await route.fetch()
          const body = (await response.json()) as { tasks?: Array<{ id: string }> }
          return route.fulfill({ response, json: { ...body, tasks: body.tasks?.filter(t => t.id !== task.id) } })
        })

        await gotoWithRetry(page, `/lists/${list.id}`)
        const area = page.locator('#task_list_area')
        await expect(area).toContainText("I couldn't load your tasks. Check your connection and try again.")
        await expect(row(page, task.title)).toHaveCount(0)

        failing = false
        await area.getByRole('button', { name: 'Retry' }).click()
        await expect(row(page, task.title)).toHaveCount(1)
      } finally {
        await outsider.close()
      }
    })
  })

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 375, height: 667 } })

    test('the empty state is the art and bubble alone, with no add-task arrow (ADEV-842 L17)', async ({ page, request }) => {
      const list = await freshList(request, 'Empty phone')
      await gotoWithRetry(page, `/lists/${list.id}`)
      await expect(emptyState(page)).toContainText(PERSONAL)
      // iOS draws no bouncing hint over the add-task bar, so neither does the web.
      await expect(emptyState(page).getByText('Add task', { exact: true })).toHaveCount(0)
    })
  })
})
