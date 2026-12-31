import { test, expect } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'

/**
 * Edit offline, reload offline, reconnect: the edit survives and syncs exactly
 * once (AWTD-1405 journey 3, AWTD-1417). Nothing in the sync is mocked; the
 * browser goes offline and the app's own queue and service worker do the work.
 *
 * Each step was broken before AWTD-1417:
 * - opening a task re-fetched the list, and offline that replaced the app
 *   with "List Not Available";
 * - the service worker had no cached page for /lists/:id, and no session, so
 *   an offline reload showed a bare network error or sent you to sign-in;
 * - every page load cleared IndexedDB, mutation queue included, so the edit
 *   was gone after the reload and never synced.
 */

type ApiTask = { id: string; title: string }

async function postJson<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const response = await request.post(url, { data })
  expect(response.ok(), `${url} returned ${response.status()}: ${await response.text()}`).toBeTruthy()
  return response.json() as Promise<T>
}

/** Titles the app's IndexedDB mutation queue holds for a task. */
async function queuedTitles(page: Page, taskId: string): Promise<string[]> {
  return page.evaluate(`(async () => {
    const db = await new Promise((resolve) => { const open = indexedDB.open('AstridOfflineDB'); open.onsuccess = () => resolve(open.result) })
    const all = await new Promise((resolve) => { const req = db.transaction('mutations').objectStore('mutations').getAll(); req.onsuccess = () => resolve(req.result) })
    db.close()
    return all.filter((m) => m.entityId === '${taskId}' && m.data && m.data.title).map((m) => m.data.title)
  })()`) as Promise<string[]>
}

/**
 * The offline cache (IndexedDB) has this task. The page-load clear empties it
 * and the offline provider's initial sync refills it; since that provider loads
 * after hydration (AWTD-1604) the refill can land seconds after the list shows.
 * Going offline before it did left an offline reload with nothing to show
 * (AWTD-1631). A person who goes offline that early has no cache either, so the
 * round trip starts once the task is cached, as it does for the worker above.
 */
async function offlineCacheHolds(page: Page, taskId: string) {
  await expect
    .poll(() => page.evaluate(`(async () => {
      const db = await new Promise((resolve) => { const open = indexedDB.open('AstridOfflineDB'); open.onsuccess = () => resolve(open.result) })
      const task = await new Promise((resolve) => { const req = db.transaction('tasks').objectStore('tasks').get('${taskId}'); req.onsuccess = () => resolve(req.result) })
      db.close()
      return !!task
    })()`), { timeout: 15_000 })
    .toBe(true)
}

async function serviceWorkerControls(page: Page) {
  await expect
    .poll(() => page.evaluate('!!(navigator.serviceWorker && navigator.serviceWorker.controller)'))
    .toBe(true)
}

/**
 * Call before the page loads; await the result before going offline. The app fetches the task
 * details code when idle, and going offline first left nothing to open (ADEV-1601). Its files are
 * requested together, so they are all here once one of them holds the title field and none is
 * still on its way.
 */
function taskDetailsCode(page: Page): () => Promise<void> {
  const isCode = (url: string) => url.includes('/_next/static/') && url.endsWith('.js')
  const loading = new Set<unknown>()
  let arrived = false
  page.on('request', (r) => { if (isCode(r.url())) loading.add(r) })
  page.on('requestfailed', (r) => loading.delete(r))
  page.on('requestfinished', async (r) => {
    if (!loading.has(r)) return
    const code = await (await r.response())?.text().catch(() => '')
    if (code?.includes('task-detail-title-input')) arrived = true
    loading.delete(r)
  })
  return () => expect.poll(() => arrived && loading.size === 0, { timeout: 15_000 }).toBe(true)
}

test.describe('Offline round trip (AWTD-1417)', () => {
  test('an edit made offline survives an offline reload and syncs exactly once', async ({ page, context, request }) => {
    test.setTimeout(90_000)
    const { list } = await postJson<{ list: { id: string } }>(request, '/api/v1/lists', {
      name: `Offline ${Date.now()}`,
      privacy: 'PRIVATE',
    })
    const title = `Offline task ${Date.now()}`
    const { task } = await postJson<{ task: ApiTask }>(request, '/api/v1/tasks', { title, listIds: [list.id] })

    // Every write to this task, from the page or the service worker.
    const writes: string[] = []
    context.on('request', (r) => {
      if (r.method() !== 'GET' && r.url().includes(`/api/v1/tasks/${task.id}`)) writes.push(r.method())
    })

    const taskDetailsCodeLoaded = taskDetailsCode(page)
    await gotoWithRetry(page, `/lists/${list.id}`)
    const row = (text: string) => page.locator('[data-task-id]').filter({ hasText: text })
    await expect(row(title)).toHaveCount(1)
    await serviceWorkerControls(page)
    await offlineCacheHolds(page, task.id)
    await taskDetailsCodeLoaded()

    await context.setOffline(true)

    // Rename it in task detail while offline.
    const renamed = `${title} (offline)`
    await row(title).click()
    await page.getByTestId('task-detail-title').click()
    await page.getByTestId('task-detail-title-input').fill(renamed)
    await page.getByTestId('task-detail-title-input').press('Enter')
    await expect(row(renamed)).toHaveCount(1)
    expect(writes).toEqual([])

    // Reload while still offline: the app comes back, with the edit.
    // The row updates at once; the queue write lands a moment later. Reload
    // only once the edit is in the app's own offline queue.
    await expect.poll(() => queuedTitles(page, task.id)).toContain(renamed)
    await page.reload()
    await expect(row(renamed)).toHaveCount(1)
    expect(writes).toEqual([])

    // Reconnect: the queued edit reaches the server, once.
    await context.setOffline(false)
    await expect
      .poll(async () => ((await (await request.get(`/api/v1/tasks/${task.id}`)).json()) as { task: ApiTask }).task.title)
      .toBe(renamed)
    await page.waitForTimeout(3000)
    expect(writes).toEqual(['PUT'])
  })

  // This used to replace the whole app with "Something went wrong", for good.
  test('a task opened offline before its details code has loaded opens on reconnect (ADEV-1601)', async ({ page, context, request }) => {
    const { list } = await postJson<{ list: { id: string } }>(request, '/api/v1/lists', {
      name: `Offline early ${Date.now()}`,
      privacy: 'PRIVATE',
    })
    const title = `Offline early task ${Date.now()}`
    await postJson(request, '/api/v1/tasks', { title, listIds: [list.id] })

    // The page is never idle, so the app has not fetched the details code yet.
    await page.addInitScript(() => { window.requestIdleCallback = () => 0 })
    await gotoWithRetry(page, `/lists/${list.id}`)
    const row = page.locator('[data-task-id]').filter({ hasText: title })
    await expect(row).toHaveCount(1)

    await context.setOffline(true)
    const codeFailed = page.waitForEvent('requestfailed', (r) => r.url().includes('/_next/static/'))
    // Not a click: hovering on the way there fetches the code too.
    await row.dispatchEvent('click')
    await codeFailed
    const loading = page.locator('[data-lazy-panel-loading]')
    await expect(loading).toBeVisible()
    await expect(row).toBeVisible()

    // The wait has a way out: on a phone the panel covers the list.
    await page.getByRole('button', { name: 'Back to list' }).click()
    await expect(loading).toHaveCount(0)
    await row.dispatchEvent('click')
    await expect(loading).toBeVisible()

    await context.setOffline(false)
    await expect(page.getByTestId('task-detail-title')).toContainText(title)
  })
})
