import { test, expect } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { settled } from './utils/settled'
import { OUTSIDER_EMAIL, addMember, freshList, postJson, readList, seat } from './utils/v1-seed'

/**
 * Messages stays on its newest line (ADEV-1573). It scrolled down only when a message or the
 * status line arrived, so a picture that loaded later, or a composer that grew, pushed the
 * newest line below the fold. "Astrid is working…" opened out of view that way on a phone.
 */
const PICTURE = '/e2e-late-picture.svg'
const NEWEST = 'The newest words'

// The service worker makes its own requests, which page.route does not see.
test.use({ serviceWorkers: 'block' })

const panel = (page: Page) => page.locator('.chat-panel-messages')
/** The posted message, not the same words still in the composer. */
const message = (page: Page, text: string) => panel(page).getByRole('paragraph').filter({ hasText: text })

/** A list's conversation, taller than any screen here, whose newest message has a picture still loading. */
async function openLongChat(page: Page, request: APIRequestContext) {
  const list = await freshList(request, 'Long chat')
  const { channel } = await postJson<{ channel: { id: string } }>(request, '/api/v1/chat/channels', { listId: list.id })
  const messages = `/api/v1/chat/channels/${channel.id}/messages`
  for (let n = 1; n < 25; n++) await postJson(request, messages, { content: `Message ${n}.` })
  await postJson(request, messages, { content: NEWEST })

  await page.route(url => url.pathname === messages, async route => {
    const response = await route.fetch()
    const body = await response.json()
    Object.assign(body.messages.at(-1), { attachmentUrl: PICTURE, attachmentType: 'image/svg+xml' })
    await route.fulfill({ response, json: body })
  })
  let release = () => {}
  const released = new Promise<void>(resolve => { release = resolve })
  await page.route(url => url.pathname === PICTURE, async route => {
    await released
    await route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180"><rect width="180" height="180" fill="teal"/></svg>',
    })
  })

  await gotoWithRetry(page, `/lists/${list.id}`)
  // A phone shows messages only after cycling the header view to them.
  const rotator = page.getByTestId('header-view-rotator').first()
  await expect(panel(page).or(rotator).first()).toBeVisible()
  if (!(await panel(page).isVisible())) await rotator.click()
  await expect(message(page, NEWEST)).toBeInViewport()

  return async function pictureLoads() {
    release()
    const picture = panel(page).locator(`img[src="${PICTURE}"]`)
    await expect.poll(() => picture.evaluate(img => img.clientHeight)).toBeGreaterThan(150)
  }
}

test('the newest message stays in view when a picture loads late, and when the composer grows', async ({ page, request }, testInfo) => {
  const pictureLoads = await openLongChat(page, request)
  await pictureLoads()
  await expect(message(page, NEWEST)).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath('late-picture.png') })

  const composer = page.getByTestId('chat-composer-card').getByRole('textbox').first()
  const before = (await composer.boundingBox())!.height
  await composer.fill('One\nTwo\nThree\nFour\nFive\nSix')
  await expect.poll(async () => (await composer.boundingBox())!.height).toBeGreaterThan(before + 20)
  await expect(message(page, NEWEST)).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath('tall-composer.png') })
})

test('a chat mention is in the bell, and opens the messages it was said in (ADEV-1701)', async ({ page, request, browser }, testInfo) => {
  const list = await freshList(request, 'Mentions')
  await addMember(request, list.id, OUTSIDER_EMAIL)
  const { ownerId } = await readList(request, list.id) as unknown as { ownerId: string }
  const { channel } = await postJson<{ channel: { id: string } }>(request, '/api/v1/chat/channels', { listId: list.id })
  const other = await seat(browser, 'outsider.json')

  // From another view, then with the list itself already on screen.
  for (const [start, words] of [['/', 'Lunch at noon'], [`/lists/${list.id}`, 'Or dinner instead']]) {
    await postJson(other.request, `/api/v1/chat/channels/${channel.id}/messages`, { content: `@[Owner](${ownerId}) ${words}` })
    await gotoWithRetry(page, start)
    const bell = page.getByTitle('Notifications').locator('visible=true').first()
    const menu = page.locator('[data-hamburger-button]').locator('visible=true').first()
    await expect(bell.or(menu).first()).toBeVisible()
    if (await menu.count()) await menu.click()
    await bell.click()
    // Named by its list too: every screen size runs as the same person, so their mentions share this bell.
    const mention = page.getByRole('dialog').getByRole('link').filter({ hasText: words }).filter({ hasText: list.name })
    await expect(mention).toBeVisible()
    await settled(page.getByRole('dialog'), 'the notifications popover')
    await page.screenshot({ path: testInfo.outputPath(`bell-${words.split(' ')[0]}.png`) })
    await mention.click()

    await expect(message(page, words)).toBeInViewport()
    await expect(page).toHaveURL(new RegExp(`/lists/${list.id}$`))
    await page.screenshot({ path: testInfo.outputPath(`opened-${words.split(' ')[0]}.png`) })
    await expect.poll(async () => {
      const inbox = await (await request.get('/api/v1/notifications?unread=1')).json() as { notifications: Array<{ chat?: { channelId: string } | null }> }
      return inbox.notifications.filter(row => row.chat?.channelId === channel.id).length
    }, 'opening it clears that chat').toBe(0)
  }
  await other.close()
})

test('a reader who scrolled up stays where they are when a picture loads', async ({ page, request }) => {
  const pictureLoads = await openLongChat(page, request)
  await message(page, 'Message 3.').scrollIntoViewIfNeeded()
  await expect(message(page, NEWEST)).not.toBeInViewport()

  await pictureLoads()
  await expect(message(page, 'Message 3.')).toBeInViewport()
  await expect(message(page, NEWEST)).not.toBeInViewport()
})
