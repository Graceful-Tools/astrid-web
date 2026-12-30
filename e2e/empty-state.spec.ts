import { test, expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { seatReader } from './utils/join-project'
import { gotoWithRetry } from './utils/test-helpers'
import { OUTSIDER_EMAIL, PROJECT_MEMBER_EMAIL, addMember, detail, freshList, listTasks, postJson, row, seat, seedTask } from './utils/v1-seed'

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

/**
 * Phone width, the row the art and the bubble share, and the art: the phone cases of astrid-core's
 * contracts/fixtures/empty-art.json (ADEV-1356).
 */
const EMPTY_ART = [
  [320, 272, 96],
  [375, 327, 99],
  [390, 342, 114],
  [402, 354, 126],
  [430, 382, 154],
  [440, 392, 160],
] as const

const artInRow = (state: Locator) => state.locator('.empty-state-row').evaluate((row) => ({
  rowWidth: Math.round(row.getBoundingClientRect().width),
  art: Math.round(row.firstElementChild!.getBoundingClientRect().width),
}))

/** Steps the phone header's one button (list, messages, board) to a view. */
async function showView(rotator: Locator, view: 'list' | 'board') {
  await expect(rotator).toBeVisible()
  for (let step = 0; step < 3; step++) {
    const current = await rotator.getAttribute('data-current')
    if (current === view) return
    await rotator.click()
    await expect(rotator).not.toHaveAttribute('data-current', current ?? '')
  }
  await expect(rotator).toHaveAttribute('data-current', view)
}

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

  test('somebody who can only read an empty list or project is not asked to add a task (ADEV-1534)', async ({ browser, request }, testInfo) => {
    const READ_ONLY = 'No tasks here yet! When someone adds one, it will show up here.'
    const DEVICES = {
      desktop: { viewport: { width: 1440, height: 900 } },
      ipad: { viewport: { width: 1024, height: 1366 }, hasTouch: true },
      phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
    }
    const open = await freshList(request, 'Empty public', 'PUBLIC')
    const shared = await freshList(request, 'Empty read-only')
    await seatReader(shared.id, PROJECT_MEMBER_EMAIL)
    const reader = await seat(browser, 'project-member.json')
    try {
      // The reader's own project, showing only the list they may read.
      const own = await freshList(reader.request, 'Reader')
      const { project } = await postJson<{ project: { id: string } }>(reader.request, '/api/v1/projects/from-list', { listId: own.id })
      const rows = await reader.request.put(`/api/v1/projects/${project.id}/board-rows`, { data: { listIds: [shared.id], viewMode: 'list' } })
      expect(rows.ok(), await rows.text()).toBeTruthy()

      for (const [device, options] of Object.entries(DEVICES)) {
        const context = await browser.newContext({ storageState: '.auth/project-member.json', ...options })
        const page = await context.newPage()
        for (const [name, url, empty] of [
          ['public-list', `/lists/${open.id}`, emptyState(page)],
          ['shared-list', `/lists/${shared.id}`, emptyState(page)],
          ['project', `/?project=${project.id}`, page.getByTestId('project-list-empty').getByTestId('empty-state')],
        ] as const) {
          await gotoWithRetry(page, url)
          await expect(empty).toContainText(READ_ONLY)
          await expect(page.getByPlaceholder(/^Add (a )?task/i)).toHaveCount(0)
          await page.screenshot({ path: testInfo.outputPath(`${name}-${device}.png`), animations: 'disabled' })
        }
        await context.close()
      }
    } finally {
      await reader.close()
    }
  })

  test('a filter that hides every task says nothing matches, and an empty list keeps its own words (ADEV-1519)', async ({
    page,
    request,
  }, testInfo) => {
    const NO_MATCH = 'No matching tasks! Try changing your filters or search.'
    const highestOnly = async (list: { id: string }) => {
      const saved = await request.put(`/api/v1/lists/${list.id}`, { data: { filterPriority: '3' } })
      expect(saved.ok(), await saved.text()).toBeTruthy()
    }
    const full = await freshList(request, 'Filtered')
    const hidden = await seedTask(request, [full.id], `Hidden ${Date.now()}`, { priority: 1 })
    await highestOnly(full)
    await gotoWithRetry(page, `/lists/${full.id}`)
    await expect(emptyState(page)).toContainText(NO_MATCH)
    await expect(row(page, hidden.title)).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('list-filtered.png'), animations: 'disabled' })

    const empty = await freshList(request, 'Filtered empty')
    await highestOnly(empty)
    await gotoWithRetry(page, `/lists/${empty.id}`)
    await expect(emptyState(page)).toContainText(PERSONAL)

    await page.getByRole('button', { name: 'Search', exact: true }).first().click()
    await page.getByPlaceholder('Search tasks and users...').first().fill(`Nothing is called this ${Date.now()}`)
    await expect(emptyState(page)).toContainText(NO_MATCH)
    await page.screenshot({ path: testInfo.outputPath('search-nothing-found.png'), animations: 'disabled' })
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
      // The bubble's 216 less its 16 each side; the art gives up the rest of the room (ADEV-1357).
      expect(await message.evaluate((p) => p.getBoundingClientRect().width)).toBeCloseTo(184, 0)
      expect(await splitWords(message)).toEqual([])
    } finally {
      await viewer.close()
    }
  })

  test('on a narrow phone the art gives way, so a long German word stays whole (ADEV-1357)', async ({ browser, request }) => {
    const list = await freshList(request, 'Empty narrow')
    await addMember(request, list.id, OUTSIDER_EMAIL)
    // A project gives the list a board, whose columns draw the same art.
    await postJson(request, '/api/v1/projects/from-list', { listId: list.id })
    const phone = await browser.newContext({
      storageState: '.auth/user.json',
      viewport: { width: 375, height: 844 },
      isMobile: true,
      hasTouch: true,
    })
    try {
      const page = await phone.newPage()
      await gotoWithRetry(page, `/de/lists/${list.id}`)
      const rotator = page.getByTestId('header-view-rotator').first()
      await showView(rotator, 'list')
      const message = emptyState(page).locator('p').first()
      await expect(message).toContainText('zusammenzuarbeiten')
      expect(await splitWords(message)).toEqual([])

      for (const [width, rowWidth, art] of EMPTY_ART) {
        await page.setViewportSize({ width, height: 844 })
        await expect.poll(() => artInRow(emptyState(page)), `a ${width} phone`).toEqual({ rowWidth, art })
      }

      // A board column has its own width, so its art is held to the rule by its own row.
      await page.setViewportSize({ width: 390, height: 844 })
      await showView(rotator, 'board')
      const column = page.locator('.board-column').getByTestId('empty-state').first()
      await expect(column).toBeVisible()
      const drawn = await artInRow(column)
      expect(drawn.art).toBe(Math.min(160, Math.max(96, drawn.rowWidth - 12 - 216)))
      expect(drawn.art).toBeLessThan(160)
    } finally {
      await phone.close()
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
