import { test, expect } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { OUTSIDER_EMAIL, addMember, detail, freshList, postJson, row, seat, seedTask } from './utils/v1-seed'

/**
 * Two people who share a first name, each with a Claude on one list (ADEV-1414). Both agents are
 * stored as "Playwright's Claude"; what a person sees has to say whose each one is.
 *
 * One test for every width: registering an agent is limited to a few an hour for each person.
 */

const OWNERS = "Playwright Owner's Claude"
const OUTSIDERS = "Playwright Outsider's Claude"

const LAYOUTS = [
  ['desktop', { width: 1440, height: 900 }],
  ['iPad', { width: 1024, height: 768 }],
  ['phone', { width: 390, height: 844 }],
] as const

const claudeOn = async (request: APIRequestContext, listId: string) =>
  (await postJson<{ agent: { id: string } }>(request, '/api/v1/custom-agents/register', { kind: 'claude', listIds: [listId] })).agent

test('the assignee, the comments and the members list say whose agent each one is (ADEV-1414)', async ({ page, request, browser }) => {
  test.slow()
  const list = await freshList(request, 'Two Playwrights')
  await addMember(request, list.id, OUTSIDER_EMAIL)
  const other = await seat(browser, 'outsider.json')
  try {
    const owners = await claudeOn(request, list.id)
    const outsiders = await claudeOn(other.request, list.id)
    const task = await seedTask(request, [list.id], 'Measure the cabinets', { assigneeId: owners.id })
    for (const [seatRequest, agent] of [[request, owners], [other.request, outsiders]] as const) {
      await postJson(seatRequest, `/api/v1/tasks/${task.id}/comments`, { content: 'Started on this.', aiAgentId: agent.id })
    }

    for (const [layout, viewport] of LAYOUTS) {
      await test.step(layout, async () => {
        await page.setViewportSize(viewport)
        await gotoWithRetry(page, `/lists/${list.id}`)
        await row(page, task.title).click()
        await expect(detail(page).getByTestId('task-detail-assignee')).toContainText(OWNERS)
        await expect(detail(page).getByText(OUTSIDERS)).toBeVisible()

        await gotoWithRetry(page, `/lists/${list.id}`)
        await page.getByRole('button', { name: 'Admin Settings' }).click()
        const dialog = page.getByRole('dialog')
        await dialog.getByRole('tab', { name: 'Members', exact: true }).click()
        await expect(dialog.getByText(OWNERS)).toBeVisible()
        await expect(dialog.getByText(OUTSIDERS)).toBeVisible()

        // The longer names leave the role readable: a phone drew the AI badge over "Member".
        const link = dialog.getByRole('link', { name: OUTSIDERS })
        const badge = await link.getByText('AI', { exact: true }).boundingBox()
        const role = await link.locator('xpath=../..').getByText(/^member$/i).boundingBox()
        expect(badge!.x + badge!.width).toBeLessThan(role!.x)      })
    }
  } finally {
    await other.close()
  }
})
