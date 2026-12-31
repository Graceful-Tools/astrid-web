import { test, expect } from '@playwright/test'
import { freshList, seedTask } from './utils/v1-seed'
import { gotoWithRetry } from './utils/test-helpers'
import { gear, listAddField, savedTask } from './utils/surface-fixtures'

/**
 * Going offline before astrid-core's permission rules have loaded (ADEV-1606). Without them the app
 * is read-only and says so. That used to last until Reload; now it ends when the network is back.
 */
test('editing comes back on reconnect when the permission rules missed the page load (ADEV-1606)', async ({ page, context, request }) => {
  test.setTimeout(45_000)
  const list = await freshList(request, 'Offline rules')
  const title = `Offline rules task ${Date.now()}`
  await seedTask(request, [list.id], title)

  let rules: 'fail' | 'hold' | 'load' = 'fail'
  let asked = () => {}
  const rulesAsked = new Promise<void>(resolve => { asked = resolve })
  let drop = () => {}
  const dropped = new Promise<void>(resolve => { drop = resolve })
  // On the context, so it also sees what the service worker fetches.
  await context.route(/astrid_rules_wasm.*\.wasm/, async route => {
    if (rules === 'load') return route.continue()
    if (rules === 'hold') {
      asked()
      await dropped
    }
    await route.abort('internetdisconnected')
  })
  const notice = page.getByRole('alert').filter({ hasText: 'Editing is unavailable' })
  const row = page.locator('[data-task-id]').filter({ hasText: title })

  // Earlier visits, so the service worker holds all of the app's code but the rules.
  await gotoWithRetry(page, `/lists/${list.id}`)
  await expect.poll(() => page.evaluate('!!(navigator.serviceWorker && navigator.serviceWorker.controller)')).toBe(true)
  await page.reload()
  await expect(notice).toBeVisible()
  await expect(row).toBeVisible()

  // This time the connection drops while the rules are on their way.
  rules = 'hold'
  await page.reload()
  await rulesAsked
  await context.setOffline(true)
  drop()
  await expect(notice).toBeVisible()
  await expect(gear(page)).toHaveCount(0)

  let reloaded = false
  page.on('load', () => { reloaded = true })
  rules = 'load'
  await context.setOffline(false)
  await expect(notice).toHaveCount(0, { timeout: 15_000 })
  await expect(gear(page)).toBeVisible()

  // Its own task, because the page's read of the list may have failed offline too (ADEV-1602).
  const added = `Added after reconnecting ${Date.now()}`
  await listAddField(page).fill(added)
  await listAddField(page).press('Enter')
  await savedTask(request, list.id, added)
  await page.locator('[data-task-id]').filter({ hasText: added }).click()
  await page.getByTestId('task-detail-title').click()
  await page.getByTestId('task-detail-title-input').fill(`${added} edited`)
  await page.getByTestId('task-detail-title-input').press('Enter')
  await savedTask(request, list.id, `${added} edited`)
  expect(reloaded).toBe(false)
})
