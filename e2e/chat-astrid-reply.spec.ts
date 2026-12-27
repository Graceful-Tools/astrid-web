import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { freshList } from './utils/v1-seed'

/**
 * ADEV-1283: no model runs in the browser, so web has to ask the server for Astrid's reply. It
 * never did, and a message to her on web was met with silence.
 */
const isReplyRequest = (url: string) => /\/chat\/channels\/[^/]+\/astrid-response$/.test(url)

/** The posted message, not the same words still in the composer. */
const message = (page: Page, text: string) =>
  page.getByTestId('chat-pane').getByRole('paragraph').filter({ hasText: text })

async function say(page: Page, text: string) {
  const composer = page.getByTestId('chat-composer-card').getByRole('textbox').first()
  await expect(composer).toBeEditable()
  await composer.fill(text)
  await composer.press('Enter')
  await expect(message(page, text)).toBeVisible()
  await expect(composer).toHaveValue('')
}

test('a My Tasks message asks Astrid to answer, and a failed request is said (ADEV-1283)', async ({ page }, testInfo) => {
  await gotoWithRetry(page, '/')
  const asked = page.waitForResponse(response => isReplyRequest(response.url()))
  await say(page, `What is due today? ${Date.now()}`)
  expect((await asked).ok()).toBe(true)

  await page.route(url => isReplyRequest(url.pathname), route => route.fulfill({ status: 500, json: { error: 'down' } }))
  const text = `And tomorrow? ${Date.now()}`
  await say(page, text)
  await expect(page.getByText(/didn't get your message/).first()).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('reply-not-requested.png') })
  // The message itself was sent, so it stays.
  await expect(message(page, text)).toBeVisible()
})

test('a list message that does not mention Astrid asks her nothing (ADEV-1283)', async ({ page, request }) => {
  const list = await freshList(request, 'Quiet chat')
  const requests: string[] = []
  page.on('request', sent => { if (isReplyRequest(sent.url())) requests.push(sent.url()) })
  await gotoWithRetry(page, `/lists/${list.id}`)
  const sent = page.waitForResponse(response =>
    response.request().method() === 'POST' && /\/chat\/channels\/[^/]+\/messages$/.test(response.url()))
  await say(page, 'Just a note')
  expect((await sent).ok()).toBe(true)
  await page.waitForTimeout(500)
  expect(requests).toEqual([])
})
