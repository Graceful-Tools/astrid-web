import { expect } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import { gotoWithRetry } from './test-helpers'
import { detail, postJson, row } from './v1-seed'

export type Agent = { id: string; email: string; kind: string }

/** What the picker and the rosters call the signed-in owner's Claude. */
export const OWNERS_CLAUDE = "Playwright Owner's Claude"

/** This seat's own Claude. Registering is limited per hour, so one from an earlier test is reused. */
export async function ownClaude(request: APIRequestContext): Promise<Agent> {
  const response = await request.get('/api/v1/custom-agents/agents')
  expect(response.ok(), await response.text()).toBeTruthy()
  const existing = ((await response.json()) as { agents: Agent[] }).agents.find(agent => agent.kind === 'claude')
  if (existing) return existing
  return (await postJson<{ agent: Agent }>(request, '/api/v1/custom-agents/register', { kind: 'claude' })).agent
}

/** Opens the task and its who picker. */
export async function openPicker(page: Page, listId: string, title: string) {
  await gotoWithRetry(page, `/lists/${listId}`)
  await row(page, title).getByText(title).click()
  const field = detail(page).getByTestId('task-detail-assignee')
  await field.getByText('Unassigned', { exact: true }).click()
  await expect(field.getByRole('textbox')).toBeVisible()
  return field
}
