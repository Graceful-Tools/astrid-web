/**
 * ADEV-1684: an agent added in project settings is on every list in the project, on a desktop, an iPad
 * and a phone. It is given a task on two of the lists, each list says where it comes from and offers no
 * way to take it off that one list, and taking it out of the project takes it off both.
 */
import { test, expect } from '@playwright/test'
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { OWNERS_CLAUDE, openPicker, ownClaude } from './utils/personal-agents'
import { gear } from './utils/surface-fixtures'
import { gotoWithRetry } from './utils/test-helpers'
import { OUTSIDER_EMAIL, freshList, postJson, readTask, seedTask } from './utils/v1-seed'

const HERE_THROUGH_PROJECT = 'This agent is here through the project. Remove it from the project instead.'

async function project(request: APIRequestContext) {
  const website = await freshList(request, 'Website')
  const budget = await freshList(request, 'Budget')
  const { project } = await postJson<{ project: { id: string; name: string } }>(request, '/api/v1/projects/from-list', { listId: website.id })
  expect((await request.put(`/api/v1/lists/${budget.id}`, { data: { projectId: project.id } })).ok()).toBeTruthy()
  return { project, lists: [website, budget] }
}

async function projectSettings(page: Page, projectId: string): Promise<Locator> {
  await gotoWithRetry(page, `/?project=${projectId}`)
  await expect(page.getByTestId('project-board')).toBeVisible()
  await gear(page).click()
  return page.getByTestId('project-settings-dialog')
}

async function listSettings(page: Page, listId: string, tab: string): Promise<Locator> {
  await gotoWithRetry(page, `/lists/${listId}`)
  await gear(page).click()
  const settings = page.getByRole('dialog')
  await settings.getByRole('tab', { name: tab, exact: true }).click()
  return settings
}

test('an agent in the project works on its lists, and leaves them with it (ADEV-1684)', async ({ page, request }, testInfo) => {
  const mine = await ownClaude(request)
  const { project: launch, lists } = await project(request)
  // Two Playwrights in the project: every screen has to say whose Claude it is.
  const joined = await request.post(`/api/v1/projects/${launch.id}/members`, { data: { email: OUTSIDER_EMAIL } })
  expect(joined.ok(), await joined.text()).toBeTruthy()
  const tasks = await Promise.all(lists.map(list => seedTask(request, [list.id], `Work on ${list.name}`, { assigneeId: null })))

  const settings = await projectSettings(page, launch.id)
  const own = settings.getByTestId('my-list-agents').locator(`[data-my-agent="${mine.id}"]`)
  await own.getByRole('button', { name: 'Add Agent' }).click()
  await expect(own.getByTestId('agent-work-from')).toHaveText('Only me')
  await expect(settings.getByTestId('project-roster').getByText(OWNERS_CLAUDE)).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('project-own-agents.png'), animations: 'disabled' })
  // From the top, as the list's picture below is.
  await settings.getByRole('heading', { name: 'Members', exact: true }).evaluate(heading => heading.scrollIntoView({ block: 'center' }))
  await page.screenshot({ path: testInfo.outputPath('project-members.png'), animations: 'disabled' })

  const saved = page.waitForResponse(r => r.url().includes(`/custom-agents/agents/${mine.id}`) && r.request().method() === 'PATCH')
  await own.getByTestId('agent-work-from').click()
  await page.getByRole('option', { name: "Everyone on the project's lists" }).click()
  expect((await saved).ok()).toBeTruthy()
  await expect(own.getByTestId('agent-work-from')).toHaveText("Everyone on the project's lists")

  // The picker offers it on both lists, where it has no seat of its own.
  for (const [index, list] of lists.entries()) {
    const field = await openPicker(page, list.id, tasks[index].title)
    await field.getByText(OWNERS_CLAUDE, { exact: true }).click()
    await expect.poll(async () => (await readTask(request, tasks[index].id))?.assigneeId).toBe(mine.id)
  }

  const members = await listSettings(page, lists[1].id, 'Members')
  const fromProject = members.getByTestId('roster-from-project')
  await expect(fromProject.getByRole('heading')).toHaveText(`From ${launch.name}`)
  await expect(fromProject.getByText(OWNERS_CLAUDE)).toBeVisible()
  const here = members.getByTestId('my-list-agents').locator(`[data-my-agent="${mine.id}"]`)
  await expect(here).toContainText(HERE_THROUGH_PROJECT)
  await expect(here.getByRole('button')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('list-members.png'), animations: 'disabled' })

  const again = (await projectSettings(page, launch.id)).getByTestId('my-list-agents').locator(`[data-my-agent="${mine.id}"]`)
  await again.getByRole('button', { name: 'Remove Agent' }).click()
  await expect(again.getByRole('button', { name: 'Add Agent' })).toBeVisible()

  // Off both lists, and the work it held is free again.
  for (const [index, list] of lists.entries()) {
    const { members: people, projectMembers = [] } = (await (await request.get(`/api/v1/lists/${list.id}/members`)).json()) as {
      members: Array<{ id: string }>
      projectMembers?: Array<{ user: { id: string } }>
    }
    expect([...people.map(({ id }) => id), ...projectMembers.map(({ user }) => user.id)]).not.toContain(mine.id)
    await expect.poll(async () => (await readTask(request, tasks[index].id))?.assigneeId ?? null).toBeNull()
  }
})

test('goals and an AI agent choice made for the project are the ones its lists show (ADEV-1684)', async ({ page, request }, testInfo) => {
  const { project: launch, lists } = await project(request)
  const settings = await projectSettings(page, launch.id)
  await expect(settings.getByRole('tab')).toHaveText(['Members', 'Admin', 'Project & Agents'])
  await settings.getByRole('tab', { name: 'Project & Agents', exact: true }).click()
  const tab = settings.getByTestId('list-agents-settings')
  await expect(tab.getByTestId('list-board-statuses')).toBeVisible()
  await expect(tab.getByTestId('list-agents-goals')).toBeVisible()
  await expect(tab.getByTestId('orchestration-project-merge')).toBeVisible()
  // Only a list chooses its project and has a loop of its own.
  await expect(tab.getByTestId('list-project-picker')).toHaveCount(0)
  await expect(tab.getByText('Run a loop for this list')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('project-agents.png'), animations: 'disabled' })

  const claims = tab.getByTestId('agent-claim-required').getByRole('switch')
  await claims.click()
  await expect(claims).toBeChecked()
  await claims.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('project-ai-agent.png'), animations: 'disabled' })
  for (const list of lists) {
    await expect.poll(async () => {
      const { list: stored } = (await (await request.get(`/api/v1/lists/${list.id}`)).json()) as { list: { agentClaimRequired?: boolean } }
      return stored.agentClaimRequired
    }).toBe(true)
  }

  const goals = await request.put(`/api/v1/projects/${launch.id}/goals`, {
    data: { goals: [{ statement: 'Launch in spring' }], guardrails: [] },
  })
  expect(goals.ok(), await goals.text()).toBeTruthy()
  const list = await listSettings(page, lists[1].id, 'Project & Agents')
  const listTab = list.getByTestId('list-agents-settings')
  await expect(listTab.getByTestId('list-agents-goals').locator('input, textarea').first()).toHaveValue('Launch in spring')
  await expect(listTab.getByTestId('agent-claim-required').getByRole('switch')).toBeChecked()
  await page.screenshot({ path: testInfo.outputPath('list-agents.png'), animations: 'disabled' })
  await listTab.getByTestId('agent-claim-required').scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('list-ai-agent.png'), animations: 'disabled' })
})
