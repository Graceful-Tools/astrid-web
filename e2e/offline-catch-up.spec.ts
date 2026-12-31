import { test, expect } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'

/**
 * A page left open while the browser is offline shows, on reconnect, what changed elsewhere in the
 * meantime (ADEV-1602). The background sync used to take the changes first and move the cursor the
 * page asked from, so the page never heard of them until a full reload.
 */

async function addTask(request: APIRequestContext, listId: string, title: string): Promise<{ id: string; title: string }> {
  const response = await request.post('/api/v1/tasks', { data: { title, listIds: [listId] } })
  expect(response.ok(), await response.text()).toBeTruthy()
  return (await response.json()).task
}

/** The offline provider's first sync has finished: until then there is no shared cursor to race with. */
async function backgroundSyncHasRun(page: Page) {
  await expect
    .poll(() => page.evaluate(`(async () => {
      const db = await new Promise((resolve) => { const open = indexedDB.open('AstridOfflineDB'); open.onsuccess = () => resolve(open.result) })
      const cursor = await new Promise((resolve) => { const req = db.transaction('syncCursors').objectStore('syncCursors').get('task'); req.onsuccess = () => resolve(req.result) })
      db.close()
      return !!cursor
    })()`), { timeout: 15_000 })
    .toBe(true)
}

test('an open list shows what was added and deleted while it was offline (ADEV-1602)', async ({ page, context, request }) => {
  test.setTimeout(90_000)
  const created = await request.post('/api/v1/lists', { data: { name: `Catch up ${Date.now()}`, privacy: 'PRIVATE' } })
  expect(created.ok(), await created.text()).toBeTruthy()
  const { list } = await created.json()
  const kept = await addTask(request, list.id, `Kept ${Date.now()}`)
  const removed = await addTask(request, list.id, `Removed ${Date.now()}`)
  const row = (text: string) => page.locator('[data-task-id]').filter({ hasText: text })

  // The live stream replays what a client missed, but only the last 15 minutes or 50 events
  // (lib/realtime). Dropping `since` stands in for having been away longer than that.
  await page.route(url => url.pathname === '/api/sse', route => {
    const url = new URL(route.request().url())
    url.searchParams.delete('since')
    return route.continue({ url: url.toString() })
  })

  // `setOffline` leaves an open stream running, which a lost network does not: keep it, to cut below.
  await page.addInitScript(() => {
    const Native = window.EventSource
    window.EventSource = class extends Native {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init)
        ;(window as unknown as { __stream: EventSource }).__stream = this
      }
    }
  })

  let lastScript = Date.now()
  page.on('requestfinished', r => { if (r.resourceType() === 'script') lastScript = Date.now() })

  const streamOpen = page.waitForResponse(r => new URL(r.url()).pathname === '/api/sse')
  await gotoWithRetry(page, `/lists/${list.id}`)
  await streamOpen
  await expect(row(kept.title)).toHaveCount(1)
  await expect(row(removed.title)).toHaveCount(1)
  await backgroundSyncHasRun(page)
  // Going offline before the page's code has loaded is offline-round-trip's subject (ADEV-1601). The
  // last of it is fetched when idle, within 1.5 s (lazy-panels.tsx), so wait for a longer quiet.
  await expect.poll(() => Date.now() - lastScript, { timeout: 30_000 }).toBeGreaterThan(2500)
  // A reload would clear this; it is how the test knows the page was never reloaded.
  await page.evaluate(() => { (window as unknown as { __noReload: boolean }).__noReload = true })

  await context.setOffline(true)
  // Stay away past the stream's first retry (3 s), which fails: one that gave up there never came back.
  const firstRetry = page.waitForRequest(r => new URL(r.url()).pathname === '/api/auth/session')
  await page.evaluate(() => {
    const { __stream } = window as unknown as { __stream: EventSource }
    __stream.close()
    __stream.dispatchEvent(new Event('error'))
  })
  const added = await addTask(request, list.id, `Added elsewhere ${Date.now()}`)
  const deletion = await request.delete(`/api/v1/tasks/${removed.id}`)
  expect(deletion.ok(), await deletion.text()).toBeTruthy()
  await expect(row(added.title)).toHaveCount(0)
  await firstRetry
  await expect(row(removed.title)).toHaveCount(1)

  await context.setOffline(false)
  await expect(row(added.title)).toHaveCount(1, { timeout: 30_000 })
  await expect(row(removed.title)).toHaveCount(0)
  await expect(row(kept.title)).toHaveCount(1)
  expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true)
})
