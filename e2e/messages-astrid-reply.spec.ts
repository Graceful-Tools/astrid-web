import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { addMember, freshList, OUTSIDER_EMAIL } from './utils/v1-seed'

/**
 * Astrid answers a message typed on web (ADEV-1290).
 *
 * The reply here is her "set up a model" message: the account has the on-device
 * model chosen, which the server cannot run. That takes the whole path (post,
 * ask, reply over SSE) and calls no AI provider.
 */

const composer = (page: Page) => page.getByTestId('chat-composer-card').getByRole('textbox')
const reply = (page: Page) => page.getByTestId('chat-pane').locator('a[href$="/settings/agents"]')
/** A message in the conversation, not the same words still in the composer. */
const sent = (page: Page, text: string) => page.getByTestId('chat-pane').getByRole('paragraph').filter({ hasText: text })

const isAsk =(url: string) => new URL(url).pathname.endsWith('/astrid-response')

test.describe('ADEV-1290: Astrid answers messages on web', () => {
  test.describe.configure({ mode: 'serial' })

  test.beforeEach(async ({ request }) => {
    // Listing the agents is what creates Astrid's own account in a fresh database.
    expect((await request.get('/api/v1/users/me/available-agents')).ok()).toBeTruthy()
    const saved = await request.patch('/api/v1/users/me/ai-preferences', {
      data: { defaultAgentId: 'apple-foundation-model' },
    })
    expect(saved.ok()).toBeTruthy()
  })

  test.afterEach(async ({ request }) => {
    await request.patch('/api/v1/users/me/ai-preferences', { data: { defaultAgentId: null } })
  })

  test('a message in My Tasks gets one reply', async ({ page }) => {
    const history = page.waitForResponse(r => r.request().method() === 'GET' && /\/messages\?limit=50$/.test(r.url()))
    await gotoWithRetry(page, '/')
    await expect(composer(page)).toBeVisible()
    // My Tasks keeps its messages between runs, so count the replies it already holds.
    const { messages } = (await (await history).json()) as { messages: Array<{ content: string }> }
    const before = messages.filter(m => m.content.includes('(/settings/agents)')).length

    const text = `What is due today? ${Date.now()}`
    await composer(page).fill(text)
    await composer(page).press('Enter')

    await expect(sent(page, text)).toBeVisible()
    await expect(reply(page)).toHaveCount(before + 1, { timeout: 15_000 })
  })

  test('in a shared list, only an @Astrid mention gets a reply', async ({ page, request }) => {
    const list = await freshList(request, 'Messages')
    await addMember(request, list.id, OUTSIDER_EMAIL)
    const asks: string[] = []
    page.on('request', r => {
      if (isAsk(r.url())) asks.push(r.url())
    })

    await gotoWithRetry(page, `/lists/${list.id}`)
    await expect(composer(page)).toBeVisible()

    const note = `Just a note ${Date.now()}`
    const saved = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/messages'))
    await composer(page).fill(note)
    await composer(page).press('Enter')
    await saved
    await expect(sent(page, note)).toBeVisible()

    await composer(page).pressSequentially('@Astrid')
    await page.getByText(/^astrid@/).first().click()
    await composer(page).pressSequentially('what is left?')
    await composer(page).press('Enter')

    await expect(reply(page)).toHaveCount(1, { timeout: 15_000 })
    // The note came first, so an ask for it would have been counted by now.
    expect(asks).toHaveLength(1)
  })
})
