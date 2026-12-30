import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { addMember, freshList, OUTSIDER_EMAIL } from './utils/v1-seed'

/**
 * ADEV-1283: no model runs in the browser, so web has to ask the server for Astrid's reply. It
 * never did, and a message to her on web was met with silence.
 */
const isReplyRequest = (url: string) => /\/chat\/channels\/[^/]+\/astrid-response$/.test(url)

const panel = (page: Page) => page.locator('.chat-panel-messages')
/** The posted message, not the same words still in the composer. */
const message = (page: Page, text: string) => panel(page).getByRole('paragraph').filter({ hasText: text })

/** A phone shows messages only after cycling the header view to them. */
async function showMessages(page: Page) {
  const rotator = page.getByTestId('header-view-rotator').first()
  await expect(panel(page).or(rotator).first()).toBeVisible()
  if (!(await panel(page).isVisible())) await rotator.click()
  await expect(panel(page)).toBeVisible()
}

async function say(page: Page, text: string) {
  const composer = page.getByTestId('chat-composer-card').getByRole('textbox').first()
  await expect(composer).toBeEditable()
  await composer.fill(text)
  await composer.press('Enter')
  await expect(message(page, text)).toBeVisible()
  await expect(composer).toHaveValue('')
}

const SCREENS = {
  desktop: { viewport: { width: 1440, height: 900 } },
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
}

for (const [name, use] of Object.entries(SCREENS)) {
  test.describe(name, () => {
    test.use(use)

    test('a My Tasks message asks Astrid to answer, and a failed request is said (ADEV-1283)', async ({ page }, testInfo) => {
      await gotoWithRetry(page, '/')
      await showMessages(page)
      const asked = page.waitForResponse(response => isReplyRequest(response.url()))
      await say(page, `What is due today? ${Date.now()}`)
      expect((await asked).ok()).toBe(true)

      await page.route(url => isReplyRequest(url.pathname), route => route.fulfill({ status: 500, json: { error: 'down' } }))
      const text = `And tomorrow? ${Date.now()}`
      await say(page, text)
      const notice = panel(page).getByRole('alert')
      await expect(notice).toContainText("didn't get your message")
      // Readable, not a toast: the toaster squeezes its words into a 4px strip.
      expect((await notice.boundingBox())!.height).toBeGreaterThan(16)
      await page.screenshot({ path: testInfo.outputPath('reply-not-requested.png') })
      // The message itself was sent, so it stays.
      await expect(message(page, text)).toBeVisible()

      await page.unrouteAll()
      await say(page, `Once more ${Date.now()}`)
      await expect(notice).toHaveCount(0)
    })
  })
}

test('Messages that could not be opened say so, and Retry opens them (ADEV-1343)', async ({ page, request }) => {
  const list = await freshList(request, 'Retry chat')
  const isChannelLookup = (url: URL) => url.pathname.endsWith('/api/v1/chat/channels')
  await page.route(isChannelLookup, route => route.fulfill({ status: 500, json: { error: 'down' } }))
  await gotoWithRetry(page, `/lists/${list.id}`)
  await expect(page.getByText('Failed to load chat')).toBeVisible()

  await page.unroute(isChannelLookup)
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(panel(page)).toBeVisible()
  await expect(page.getByText('Failed to load chat')).toHaveCount(0)
})

test('a message in a list of one asks Astrid without a mention (ADEV-1561)', async ({ page, request }) => {
  const list = await freshList(request, 'Chat of one')
  await gotoWithRetry(page, `/lists/${list.id}`)
  const asked = page.waitForResponse(response => isReplyRequest(response.url()))
  await say(page, 'what is due?')
  expect((await asked).ok()).toBe(true)
})

test('a message in a shared list that does not mention Astrid asks her nothing (ADEV-1283)', async ({ page, request }) => {
  const list = await freshList(request, 'Quiet chat')
  await addMember(request, list.id, OUTSIDER_EMAIL)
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

/** The account has no provider key, so her reply is the "set up a model" one: the whole path, and no provider call. */
test('an @Astrid mention in a list gets her reply in the conversation (ADEV-1290)', async ({ page, request }) => {
  // Listing the agents is what creates Astrid's own account in a fresh database.
  expect((await request.get('/api/v1/users/me/available-agents')).ok()).toBe(true)
  const list = await freshList(request, 'Astrid chat')
  await gotoWithRetry(page, `/lists/${list.id}`)
  const composer = page.getByTestId('chat-composer-card').getByRole('textbox').first()
  await expect(composer).toBeEditable()
  await composer.pressSequentially('@Astrid')
  await page.getByText(/^astrid@/).first().click()
  await composer.pressSequentially('what is left?')
  await composer.press('Enter')
  await expect(panel(page).locator('a[href$="/settings/agents"]')).toHaveCount(1, { timeout: 15_000 })
})
