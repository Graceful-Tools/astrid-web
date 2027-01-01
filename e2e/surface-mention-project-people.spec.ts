/**
 * ADEV-1691: `@` offers the people who are on the list only through its project, in a task's comments
 * and in the list's chat, on a desktop, an iPad and a phone. The project member has no seat on either
 * list; the outsider is on the sibling list alone.
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { agentEmail } from '../lib/brand/agent-emails'
import { OUTSIDER_EMAIL, PROJECT_MEMBER_EMAIL, addMember, freshList, postJson, seat } from './utils/v1-seed'
import { gotoWithRetry } from './utils/test-helpers'
import { joinProject } from './utils/join-project'

const MEMBER = 'Playwright Project Member'
const GUEST = 'Playwright Outsider'

const option = (page: Page, name: string) => page.locator('button[data-selected]').filter({ hasText: name })

test('a comment offers the project\'s people once, and nobody from a sibling list (ADEV-1691)', async ({ page, request }, testInfo) => {
  const website = await freshList(request, 'Website')
  const budget = await freshList(request, 'Budget')
  const { project } = await postJson<{ project: { id: string } }>(request, '/api/v1/projects/from-list', { listId: website.id })
  expect((await request.put(`/api/v1/lists/${budget.id}`, { data: { projectId: project.id } })).ok()).toBeTruthy()
  await joinProject(request, project.id, PROJECT_MEMBER_EMAIL)
  await addMember(request, budget.id, OUTSIDER_EMAIL)
  const { task } = await postJson<{ task: { id: string } }>(request, '/api/v1/tasks', { title: 'Plan the launch', listIds: [website.id] })

  await gotoWithRetry(page, `/lists/${website.id}?task=${task.id}`)
  const box = page.getByTestId('comment-composer-card').getByRole('textbox')
  await box.click()
  await box.pressSequentially('@')
  await expect(option(page, MEMBER)).toHaveCount(1)
  await expect(option(page, MEMBER)).toContainText(PROJECT_MEMBER_EMAIL)
  await expect(option(page, GUEST)).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('mention-project-people.png'), animations: 'disabled' })
  await option(page, MEMBER).click()
  await expect(box).toHaveValue(new RegExp(`@\\[${MEMBER}\\]`))
})

test('an agent in the project is offered, and marked as one (ADEV-1683)', async ({ page, request }, testInfo) => {
  const website = await freshList(request, 'Website')
  const { project } = await postJson<{ project: { id: string } }>(request, '/api/v1/projects/from-list', { listId: website.id })
  await joinProject(request, project.id, PROJECT_MEMBER_EMAIL)
  const { member } = await postJson<{ member: { user: { id: string; name: string } } }>(
    request, `/api/v1/projects/${project.id}/members`, { email: agentEmail('claude') },
  )
  const { task } = await postJson<{ task: { id: string } }>(request, '/api/v1/tasks', { title: 'Plan the launch', listIds: [website.id] })

  await gotoWithRetry(page, `/lists/${website.id}?task=${task.id}`)
  const box = page.getByTestId('comment-composer-card').getByRole('textbox')
  await box.click()
  await box.pressSequentially('@')
  await expect(option(page, member.user.name)).toHaveCount(1)
  await expect(option(page, member.user.name).getByText('AI', { exact: true })).toBeVisible()
  await expect(option(page, MEMBER).getByText('AI', { exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('mention-project-agent.png'), animations: 'disabled' })
})

test('the list\'s chat offers them too (ADEV-1691)', async ({ page, request }, testInfo) => {
  const website = await freshList(request, 'Website')
  const { project } = await postJson<{ project: { id: string } }>(request, '/api/v1/projects/from-list', { listId: website.id })
  await joinProject(request, project.id, PROJECT_MEMBER_EMAIL)
  await gotoWithRetry(page, `/lists/${website.id}`)
  // A phone and a tablet show messages only after cycling the header view to them.
  const panel = page.locator('.chat-panel-messages')
  const rotator = page.getByTestId('header-view-rotator').first()
  await expect(panel.or(rotator).first()).toBeVisible()
  await expect(async () => {
    if (!(await panel.isVisible())) await rotator.click()
    await expect(panel).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 15_000 })
  const box = page.getByTestId('chat-composer-card').getByRole('textbox').first()
  await box.click()
  await box.pressSequentially('@')
  await expect(option(page, MEMBER)).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath('mention-in-chat.png'), animations: 'disabled' })
})

test('a guest on the one list is offered them by name, with no address (ADEV-1691)', async ({ request, browser }, testInfo) => {
  const website = await freshList(request, 'Website')
  const { project } = await postJson<{ project: { id: string } }>(request, '/api/v1/projects/from-list', { listId: website.id })
  await joinProject(request, project.id, OUTSIDER_EMAIL)
  await addMember(request, website.id, PROJECT_MEMBER_EMAIL)
  const { task } = await postJson<{ task: { id: string } }>(request, '/api/v1/tasks', { title: 'Plan the launch', listIds: [website.id] })
  const guest = await seat(browser, 'project-member.json')
  try {
    const page = await guest.newPage()
    await gotoWithRetry(page, `/lists/${website.id}?task=${task.id}`)
    const box = page.getByTestId('comment-composer-card').getByRole('textbox')
    await box.click()
    await box.pressSequentially('@')
    await expect(option(page, GUEST)).toHaveCount(1)
    await expect(option(page, GUEST)).not.toContainText(OUTSIDER_EMAIL)
    await page.screenshot({ path: testInfo.outputPath('mention-as-guest.png'), animations: 'disabled' })
  } finally {
    await guest.close()
  }
})
