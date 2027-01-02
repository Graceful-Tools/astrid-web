import { test, expect } from '@playwright/test'
import type { Page, TestInfo } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { postJson } from './utils/v1-seed'

/**
 * "I run it" for Messages (ADEV-1284): the choice on Astrid's row, then a message sent in
 * Messages through offline, waiting, working and its one answer. The test plays the computer,
 * through the endpoints the real one calls.
 *
 * The choice belongs to the account every signed-in spec shares, so it is put back at the end.
 */
const MODES = '/api/v1/users/me/agent-modes'
const COMPUTER = '/api/v1/chat/computer'

test.describe.configure({ mode: 'serial' })
/** Lets go of the claim a test holds. A claimed message outlives the choice, so a retry would still show it (ADEV-1573). */
let letGo: (() => Promise<unknown>) | null = null
test.afterEach(async ({ request }) => {
  await letGo?.()
  letGo = null
  // The picker starts on the agent this computer last named (ADEV-1761), so that is put back too.
  await request.post(COMPUTER, { data: { computerId: 'e2e-computer', harness: 'claude' } })
  await request.put(MODES, { data: { agent: 'astrid', mode: 'api' } })
})

const shot = async (page: Page, testInfo: TestInfo, name: string) =>
  testInfo.attach(name, { body: await page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: 'disabled' }), contentType: 'image/png' })

for (const [layout, viewport] of [
  ['desktop', { width: 1280, height: 900 }],
  ['ipad', { width: 1024, height: 1366 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`Astrid's row offers the choice and its setup (${layout})`, async ({ page, request }, testInfo) => {
    await page.setViewportSize(viewport)
    await gotoWithRetry(page, '/settings/agents-connections')
    const runner = page.getByTestId('messages-runner')
    await expect(runner.getByText('Replies in seconds. Uses your API key.')).toBeVisible()
    await runner.scrollIntoViewIfNeeded()
    await shot(page, testInfo, `settings-astrid-runs-it-${layout}`)

    const stored = page.waitForResponse(r => r.url().includes('/agent-modes') && r.request().method() === 'PUT')
    await runner.getByRole('radio', { name: 'I run it' }).click()
    expect((await stored).ok()).toBeTruthy()
    await page.reload()
    await expect(runner.getByRole('radio', { name: 'I run it' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('messages-computer-steps').locator('> li')).toHaveCount(3)
    // ADEV-1372: on a phone the line broke between the option's two hyphens.
    const option = runner.getByText('--model sonnet', { exact: true })
    await expect(option).toBeVisible()
    expect(await option.evaluate(element => element.getClientRects().length)).toBe(1)
    await runner.scrollIntoViewIfNeeded()
    await shot(page, testInfo, `settings-i-run-it-${layout}`)

    // ADEV-1395: another agent is named in the steps and the command.
    const copilot = runner.getByRole('radiogroup', { name: 'Which agent' }).getByRole('radio', { name: 'GitHub Copilot' })
    await copilot.click()
    await expect(copilot).toHaveAttribute('aria-checked', 'true')
    // ADEV-1436: Copilot's first step is GitHub's own sign-in, its command unbroken on a phone.
    await expect(page.getByTestId('messages-computer-steps').locator('> li').first()).toContainText("install GitHub's command line (gh)")
    const signIn = runner.getByText('gh auth login', { exact: true })
    await expect(signIn).toBeVisible()
    expect(await signIn.evaluate(element => element.getClientRects().length)).toBe(1)
    await expect(runner.getByText(/astrid-agent chat --install --harness copilot$/)).toBeVisible()
    await shot(page, testInfo, `settings-i-run-it-copilot-${layout}`)

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(0)

    // The page clips what sticks out of the card, so the check above cannot see it (ADEV-1285).
    const create = runner.getByRole('button', { name: 'Create credentials for this workflow' })
    const [button, steps] = [await create.boundingBox(), await page.getByTestId('messages-computer-steps').boundingBox()]
    expect(button!.x + button!.width).toBeLessThanOrEqual(steps!.x + steps!.width + 0.5)

    // ADEV-1761: the command was run with Codex, and settings opened again.
    await postJson(request, COMPUTER, { computerId: 'e2e-computer', harness: 'codex' })
    await page.reload()
    await expect(runner.getByRole('radio', { name: 'Codex' })).toHaveAttribute('aria-checked', 'true')
    await runner.scrollIntoViewIfNeeded()
    await shot(page, testInfo, `settings-i-run-it-reopened-${layout}`)

    // ADEV-1767: picking another agent changes only the command, and a line says so until it is run.
    const stillCodex = runner.getByText('Your computer still answers with Codex. To change that, run the command below on it.')
    await expect(stillCodex).toHaveCount(0)
    await copilot.click()
    await expect(stillCodex).toBeVisible()
    await shot(page, testInfo, `settings-i-run-it-switching-${layout}`)
    await postJson(request, COMPUTER, { computerId: 'e2e-computer', harness: 'copilot' })
    await runner.getByRole('button', { name: 'Test', exact: true }).click()
    await expect(stillCodex).toHaveCount(0)
    await expect(copilot).toHaveAttribute('aria-checked', 'true')
  })
}

test('a message waits for the computer and gets one answer', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const choice = await request.put(MODES, { data: { agent: 'astrid', mode: 'polling' } })
  expect(choice.ok(), await choice.text()).toBeTruthy()

  await gotoWithRetry(page, '/')
  const composer = page.getByTestId('chat-composer-card')
  const question = `What is due today? ${Date.now()}`
  await composer.locator('textarea').fill(question)
  await composer.locator('textarea').press('Enter')

  // No computer has checked in lately, or one has: both are honest, neither is an answer.
  const status = page.getByTestId('chat-computer-status')
  await expect(status).toHaveText(/Waiting for your computer|Your computer looks offline/)
  await shot(page, testInfo, 'messages-before-check-in')

  const { pending } = await postJson<{ pending: Array<{ messageId: string; content: string }> }>(request, COMPUTER, {
    computerId: 'e2e-computer',
    name: 'E2E computer',
  })
  const { messageId } = pending.find(message => message.content === question)!
  const act = (data: object) => postJson<{ claimToken: string }>(request, `${COMPUTER}/requests/${messageId}`, { computerId: 'e2e-computer', ...data })

  const { claimToken } = await act({ action: 'claim' })
  // Refused once the message is answered, which is as good.
  letGo = () => request.post(`${COMPUTER}/requests/${messageId}`, { data: { action: 'release', computerId: 'e2e-computer', claimToken } })
  // By its event, or by the 20-second refresh where the test server has no Redis.
  const working = page.getByTestId('chat-agent-working')
  await expect(working).toHaveText('Astrid is working…', { timeout: 30_000 })
  await expect(status).toHaveCount(0)
  // Saved, not only announced: it is there again after a reload.
  await page.reload()
  await expect(working).toHaveText('Astrid is working…')
  await shot(page, testInfo, 'messages-working')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Show messages' }).click()
  await expect(working).toBeInViewport()
  await shot(page, testInfo, 'messages-working-phone')
  await page.setViewportSize({ width: 1440, height: 900 })

  const second = await request.post(`${COMPUTER}/requests/${messageId}`, { data: { action: 'claim', computerId: 'another' } })
  expect(second.status()).toBe(409)

  const answer = `Two things are due today. ${messageId}`
  await act({ action: 'reply', claimToken, content: answer })
  await act({ action: 'reply', claimToken, content: answer })
  await expect(working).toHaveCount(0, { timeout: 30_000 })
  await page.reload()
  await expect(page.getByText(answer)).toHaveCount(1)
  await shot(page, testInfo, 'messages-answered')
})
