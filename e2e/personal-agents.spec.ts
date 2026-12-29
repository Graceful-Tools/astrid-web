import { test, expect } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { OUTSIDER_EMAIL, addMember, detail, freshList, postJson, readTask, row, seat, seedTask } from './utils/v1-seed'

/**
 * Two people, one list, each with their own Claude (ADEV-1381).
 *
 * Each sees both agents by their owners' names, gives work to their own, and is told why not to the
 * other's until its owner opens it to the list. At phone and desktop widths.
 */
test.describe.configure({ mode: 'serial' })

type Agent = { id: string; email: string; kind: string }

/** This seat's own Claude. Registering is limited per hour, so one from an earlier test is reused. */
async function ownClaude(request: APIRequestContext): Promise<Agent> {
  const response = await request.get('/api/v1/custom-agents/agents')
  expect(response.ok(), await response.text()).toBeTruthy()
  const existing = ((await response.json()) as { agents: Agent[] }).agents.find(agent => agent.kind === 'claude')
  if (existing) return existing
  return (await postJson<{ agent: Agent }>(request, '/api/v1/custom-agents/register', { kind: 'claude' })).agent
}

/** Opens the list's settings on Members and returns the section with the viewer's own agents. */
async function openMyAgents(page: Page, listId: string) {
  await gotoWithRetry(page, `/lists/${listId}`)
  await page.getByRole('button', { name: 'Admin Settings' }).click()
  await page.getByRole('dialog').getByRole('tab', { name: 'Members', exact: true }).click()
  return page.getByTestId('my-list-agents')
}

/** Opens the task and its who picker. */
async function openPicker(page: Page, listId: string, title: string) {
  await gotoWithRetry(page, `/lists/${listId}`)
  await row(page, title).getByText(title).click()
  const field = detail(page).getByTestId('task-detail-assignee')
  await field.getByText('Unassigned', { exact: true }).click()
  await expect(field.getByRole('textbox')).toBeVisible()
  return field
}

const OWNERS = "Playwright Owner's Claude"
const OUTSIDERS = "Playwright Outsider's Claude"

for (const [layout, viewport] of [
  ['desktop', { width: 1280, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`each person's Claude on one list (${layout})`, async ({ page, request, browser }, testInfo) => {
    const other = await seat(browser, 'outsider.json')
    try {
      const mine = await ownClaude(request)
      const theirs = await ownClaude(other.request)
      const list = await freshList(request, `Team agents ${layout}`)
      await addMember(request, list.id, OUTSIDER_EMAIL)
      const task = await seedTask(request, [list.id], `Whose Claude ${layout}`, { assigneeId: null })

      // Each adds their own from the list's settings; the second is an ordinary member.
      await page.setViewportSize(viewport)
      const mySection = await openMyAgents(page, list.id)
      const myRow = mySection.locator(`[data-my-agent="${mine.id}"]`)
      await myRow.getByRole('button', { name: 'Add Agent' }).click()
      await expect(myRow.getByTestId('agent-work-from')).toHaveText('Only me')
      // The roster names it too, with the tool's icon.
      await expect(page.getByRole('dialog').locator(`a[href="/u/${mine.id}"] img[src*="agent-icon"]`)).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath(`members-${layout}.png`) })

      const otherPage = await other.newPage()
      await otherPage.setViewportSize(viewport)
      const theirSection = await openMyAgents(otherPage, list.id)
      const theirRow = theirSection.locator(`[data-my-agent="${theirs.id}"]`)
      await theirRow.getByRole('button', { name: 'Add Agent' }).click()
      await expect(theirRow.getByTestId('agent-work-from')).toHaveText('Only me')

      // The owner sees both by name; the other's says why it is not theirs to use.
      const field = await openPicker(page, list.id, task.title)
      await expect(field.getByText(OWNERS, { exact: true })).toBeVisible()
      await field.getByText(OUTSIDERS, { exact: true }).scrollIntoViewIfNeeded()
      await expect(field.getByText('Only Playwright Outsider can give work to this agent')).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath(`picker-${layout}.png`) })
      await field.getByText(OUTSIDERS, { exact: true }).click()
      expect((await readTask(request, task.id))?.assigneeId ?? null).not.toBe(theirs.id)

      // And so does the member, the other way round.
      const otherField = await openPicker(otherPage, list.id, task.title)
      await expect(otherField.getByText(OUTSIDERS, { exact: true })).toBeVisible()
      await expect(otherField.getByText('Only Playwright Owner can give work to this agent')).toBeVisible()

      // Their own takes the task, and the task says whose it is, told apart from the other's (ADEV-1414).
      await field.getByText(OWNERS, { exact: true }).click()
      await expect.poll(async () => (await readTask(request, task.id))?.assigneeId).toBe(mine.id)
      await expect(detail(page).getByTestId('task-detail-assignee')).toContainText(OWNERS)
      await page.screenshot({ path: testInfo.outputPath(`task-${layout}.png`) })

      // Opened to everyone on the list, the member can use the owner's too.
      const again = (await openMyAgents(page, list.id)).locator(`[data-my-agent="${mine.id}"]`)
      await again.getByTestId('agent-work-from').click()
      const saved = page.waitForResponse(r => r.url().includes(`/custom-agents/agents/${mine.id}`) && r.request().method() === 'PATCH')
      await page.getByRole('option', { name: 'Everyone on this list' }).click()
      expect((await saved).ok()).toBeTruthy()
      await expect(again.getByTestId('agent-work-from')).toHaveText('Everyone on this list')

      const second = await seedTask(request, [list.id], `For anyone ${layout}`, { assigneeId: null })
      const openField = await openPicker(otherPage, list.id, second.title)
      await openField.getByText(OWNERS, { exact: true }).click()
      await expect.poll(async () => (await readTask(request, second.id))?.assigneeId).toBe(mine.id)
    } finally {
      await other.close()
    }
  })
}

test("Agents & Connections calls it by its owner's name, not its address (ADEV-1423)", async ({ page, request }, testInfo) => {
  const mine = await ownClaude(request)
  // The native apps draw this row's `name` as it is sent.
  const response = await request.get('/api/v1/users/me/connections')
  expect(response.ok(), await response.text()).toBeTruthy()
  const { connections } = (await response.json()) as { connections: Array<{ id: string; kind: string; name: string; actsAs: string }> }
  expect(connections.find(connection => connection.id === mine.id)).toMatchObject({
    kind: 'customAgent',
    name: "Playwright's Claude",
    actsAs: mine.email,
  })

  for (const [layout, viewport] of [
    ['phone', { width: 390, height: 844 }],
    ['ipad', { width: 1024, height: 1366 }],
    ['desktop', { width: 1440, height: 900 }],
  ] as const) {
    await page.setViewportSize(viewport)
    await gotoWithRetry(page, '/settings/agents-connections')
    await page.getByText('Custom Agents', { exact: true }).click()
    // In the row with its address: the Astrid card below can name it as well.
    const name = page.getByText(mine.email, { exact: true }).locator('..').getByText("Playwright's Claude", { exact: true })
    await expect(name).toBeVisible()
    await name.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath(`connections-${layout}.png`) })
  }
})

test('Connect asks whose agent it is, at phone width too', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await gotoWithRetry(page, '/settings/agents-connections')
  // Codex is already on "I run it", so this saves nothing; agents-connections-page changes Gemini.
  await page.locator('[data-agent-row="codex"]').getByRole('radio', { name: 'I run it' }).click()
  const dialog = page.getByTestId('connect-agent-dialog')
  await expect(dialog.getByTestId('connect-just-mine')).toBeVisible()
  await expect(dialog.getByTestId('connect-shared')).toBeVisible()
  // Settled, and all of it on the screen.
  await dialog.evaluate(node => Promise.all(node.getAnimations({ subtree: true }).map(animation => animation.finished)))
  const box = (await dialog.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(390)
  await page.screenshot({ path: testInfo.outputPath('setup-choice-phone.png') })
})
