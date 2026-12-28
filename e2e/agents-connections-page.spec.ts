import { test, expect } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'

/**
 * Agents & Connections (ADEV-1221): who runs an agent is chosen on its row, as on
 * iPhone, and the choice is stored. Checked at phone and desktop widths, where the
 * three words must fit on the row.
 *
 * It uses Gemini because the choice belongs to the account, which every signed-in spec
 * shares: agent-journey and start-here work as Claude, Codex, Copilot and Muse, so those
 * rows are Connected (no Connect button), and turning one off here would break them there.
 */
// Both layouts change the same user's Gemini mode, so they must not run in parallel (ADEV-1225).
test.describe.configure({ mode: 'serial' })

for (const [layout, viewport] of [
  ['desktop', { width: 1280, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`an agent's row holds the whole choice (${layout})`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await gotoWithRetry(page, '/settings/agents-connections')
    const row = page.locator('[data-agent-row="gemini"]')
    await expect(row.getByRole('radio')).toHaveCount(3)
    // Each choice stays on one line.
    for (const option of await row.getByRole('radio').all()) expect((await option.boundingBox())!.height).toBeLessThan(48)
    await row.getByRole('radio', { name: /^Astrid runs it$/ }).click()
    await expect(row.locator('input[type="password"]')).toBeVisible()

    const stored = page.waitForResponse(r => r.url().includes('/agent-modes') && r.request().method() === 'PUT')
    await row.getByRole('radio', { name: 'Off' }).click()
    expect((await stored).ok()).toBeTruthy()
    await page.reload()
    await expect(row.getByRole('radio', { name: 'Off' })).toHaveAttribute('aria-checked', 'true')

    // Choosing it asks whose agent it is, then shows the steps (ADEV-1381). The shared one here:
    // "Just mine" would leave this account an agent the next layout is not asked about.
    await row.getByRole('radio', { name: 'I run it' }).click()
    await page.getByTestId('connect-shared').click()
    await expect(page.getByTestId('connection-steps')).toBeVisible()
    await page.getByTestId('connect-agent-dialog').getByRole('button', { name: 'Done' }).click()
    await expect(row.getByTestId('connect-agent-open')).toBeVisible()

    // Nothing on the page is wider than the screen.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })
}
