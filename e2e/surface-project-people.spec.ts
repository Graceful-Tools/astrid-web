/**
 * The people of a project in List settings, on a desktop, an iPad and a phone (ADEV-1582): the E rows
 * of the access matrix in docs/specs/PROJECT_MEMBERSHIP.md. Each test starts with its rows. The seats:
 * the owner is PO, "project member" is PM, the outsider is the guest on one list (LM), and the viewer
 * is whoever joins during the test. The guest's own screen (R2) needs a seat that has the feature, so
 * there the outsider is in the project and "project member" is the guest. What the screen says is checked against the server every time.
 */
import { test, expect } from '@playwright/test'
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { OUTSIDER_EMAIL, PROJECT_MEMBER_EMAIL, addMember, freshList, postJson, seat } from './utils/v1-seed'
import { gotoWithRetry } from './utils/test-helpers'
import { joinProject } from './utils/join-project'
import { gear } from './utils/surface-fixtures'

const VIEWER_EMAIL = 'playwright-viewer@example.test'
const MEMBER = 'Playwright Project Member'
const GUEST = 'Playwright Outsider'
const NEWCOMER = 'Playwright Viewer'

interface World { projectId: string; projectName: string; website: { id: string; name: string }; budget: { id: string; name: string } }

/** A project of the owner's with two lists, and one member in it. */
async function launch(request: APIRequestContext, member = PROJECT_MEMBER_EMAIL): Promise<World> {
  const website = await freshList(request, 'Website')
  const budget = await freshList(request, 'Budget')
  const { project } = await postJson<{ project: { id: string; name: string } }>(request, '/api/v1/projects/from-list', { listId: website.id })
  const moved = await request.put(`/api/v1/lists/${budget.id}`, { data: { projectId: project.id } })
  expect(moved.ok(), await moved.text()).toBeTruthy()
  await joinProject(request, project.id, member)
  return { projectId: project.id, projectName: project.name, website, budget }
}

const roleInProject = async (request: APIRequestContext, projectId: string, email: string) => {
  const { members } = (await (await request.get(`/api/v1/projects/${projectId}/members`)).json()) as { members: Array<{ user: { email: string }; role: string }> }
  return members.find(({ user }) => user.email === email)?.role ?? null
}
const opens = async (request: APIRequestContext, listId: string) => (await request.get(`/api/v1/lists/${listId}`)).ok()

/** List settings on its Members tab. */
async function members(page: Page, listId: string): Promise<Locator> {
  await gotoWithRetry(page, `/lists/${listId}`)
  await gear(page).click()
  const settings = page.getByRole('dialog')
  await settings.getByRole('tab', { name: 'Members', exact: true }).click()
  await expect(settings.getByTestId('project-roster')).toBeVisible()
  return settings
}
const rowOf = (settings: Locator, name: string) => settings.getByTestId('list-member-row').filter({ hasText: name })
async function choose(page: Page, settings: Locator, name: string, item: string | RegExp) {
  await rowOf(settings, name).getByRole('button', { name: /^More/ }).click()
  await page.getByRole('menu').getByText(item).click()
}

test('R1, R5, R6: two groups, each person once, and a project member made admin of one list (ADEV-1582)', async ({ page, request }, testInfo) => {
  const w = await launch(request)
  await addMember(request, w.website.id, OUTSIDER_EMAIL)
  const settings = await members(page, w.website.id)
  const fromProject = settings.getByTestId('roster-from-project')
  const onlyHere = settings.getByTestId('roster-only-on-list')
  await expect(fromProject.getByRole('heading')).toHaveText(`From ${w.projectName}`)
  await expect(onlyHere.getByRole('heading')).toHaveText('Only on this list')
  await expect(rowOf(fromProject, MEMBER)).toHaveCount(1)
  await expect(rowOf(onlyHere, GUEST)).toHaveCount(1)
  await expect(rowOf(settings, MEMBER)).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath('roster.png'), animations: 'disabled' })

  await choose(page, settings, MEMBER, 'Admin on this list')
  await expect(rowOf(fromProject, MEMBER)).toContainText('Admin on this list')
  await expect(rowOf(settings, MEMBER)).toHaveCount(1)
  expect(await roleInProject(request, w.projectId, PROJECT_MEMBER_EMAIL)).toBe('member')
  await rowOf(settings, MEMBER).getByRole('button', { name: /^More/ }).click()
  await expect(page.getByRole('menu').getByRole('menuitemcheckbox')).toBeChecked()
  await page.screenshot({ path: testInfo.outputPath('member-menu.png'), animations: 'disabled' })
  await page.getByRole('menu').getByRole('menuitemcheckbox').click()
  await expect(rowOf(fromProject, MEMBER)).not.toContainText('Admin on this list')
})

test('adding asks where: only this list first, then the whole project (ADEV-1582)', async ({ page, request, browser }, testInfo) => {
  const w = await launch(request)
  const settings = await members(page, w.website.id)
  const invite = async (email: string, where?: 'project') => {
    await settings.getByTestId('list-members-invite').click()
    await settings.getByLabel('Email Address').fill(email)
    await expect(settings.getByTestId('invite-where-list')).toBeChecked()
    if (where) await settings.getByTestId('invite-where-project').check()
    await expect(settings.getByText(`They'll see every list in ${w.projectName}, including lists added later.`)).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`add-${where ?? 'list'}.png`), animations: 'disabled' })
    await settings.getByRole('button', { name: 'Send Invitation' }).click()
  }
  await invite(OUTSIDER_EMAIL)
  await expect(rowOf(settings.getByTestId('roster-only-on-list'), GUEST)).toHaveCount(1)
  expect(await roleInProject(request, w.projectId, OUTSIDER_EMAIL)).toBeNull()

  await invite(VIEWER_EMAIL, 'project')
  await expect(rowOf(settings.getByTestId('roster-from-project'), NEWCOMER)).toHaveCount(1)
  expect(await roleInProject(request, w.projectId, VIEWER_EMAIL)).toBe('member')

  // Every list, and one added later; the guest has the one list alone.
  const later = await freshList(request, 'Later')
  expect((await request.put(`/api/v1/lists/${later.id}`, { data: { projectId: w.projectId } })).ok()).toBeTruthy()
  const [newcomer, guest] = [await seat(browser, 'viewer.json'), await seat(browser, 'outsider.json')]
  try {
    for (const list of [w.website, w.budget, later]) expect(await opens(newcomer.request, list.id)).toBe(true)
    expect(await opens(guest.request, w.website.id)).toBe(true)
    for (const list of [w.budget, later]) expect(await opens(guest.request, list.id)).toBe(false)
  } finally {
    await newcomer.close()
    await guest.close()
  }
})

test('R2, R3, R8: a guest sees the project\'s people by name, no address, and may only leave the list (ADEV-1582)', async ({ request, browser }, testInfo) => {
  const w = await launch(request, OUTSIDER_EMAIL)
  await addMember(request, w.website.id, PROJECT_MEMBER_EMAIL)
  await addMember(request, w.budget.id, VIEWER_EMAIL)
  await postJson(request, `/api/v1/projects/${w.projectId}/members`, { email: `pending-${Date.now()}@example.test`, role: 'member' })
  const guest = await seat(browser, 'project-member.json')
  try {
    const page = await guest.newPage()
    const settings = await members(page, w.website.id)
    await expect(rowOf(settings.getByTestId('roster-from-project'), GUEST)).toHaveCount(1)
    await expect(settings.getByText(OUTSIDER_EMAIL)).toHaveCount(0)
    await expect(settings.getByText(NEWCOMER)).toHaveCount(0)
    await expect(settings.getByText(/^pending-/)).toHaveCount(0)
    await expect(settings.getByTestId('list-members-invite')).toHaveCount(0)
    await expect(settings.getByRole('button', { name: 'Leave List' })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('guest.png'), animations: 'disabled' })
  } finally {
    await guest.close()
  }
})

test('L2, L3, L4: removing somebody names what they lose and keep, and takes it away while they look (ADEV-1582)', async ({ page, request, browser }, testInfo) => {
  const w = await launch(request)
  await addMember(request, w.website.id, PROJECT_MEMBER_EMAIL)
  const member = await seat(browser, 'project-member.json')
  try {
    const settings = await members(page, w.website.id)
    await choose(page, settings, MEMBER, `Remove from ${w.projectName}`)
    const confirm = page.getByTestId('project-departure-confirm')
    await expect(confirm.getByText(`They'll lose access to: ${w.budget.name}`)).toBeVisible()
    await expect(confirm.getByText(`They'll still be on: ${w.website.name}`)).toBeVisible()
    await confirm.getByRole('checkbox', { name: 'Remove from those too' }).check()
    await page.screenshot({ path: testInfo.outputPath('remove.png'), animations: 'disabled' })
    expect(await opens(member.request, w.website.id)).toBe(true)
    await confirm.getByTestId('project-departure-confirm-action').click()
    // While the confirm is up it hides the settings from every query, the row included.
    await expect(confirm).toHaveCount(0)
    await expect(settings.getByTestId('project-roster')).toBeVisible()
    await expect(rowOf(settings, MEMBER)).toHaveCount(0)
    for (const list of [w.website, w.budget]) expect(await opens(member.request, list.id)).toBe(false)
  } finally {
    await member.close()
  }
})

test('L8: somebody here through the project leaves the project, and every list goes (ADEV-1582)', async ({ request, browser }, testInfo) => {
  const w = await launch(request)
  const member = await seat(browser, 'project-member.json')
  try {
    const page = await member.newPage()
    const settings = await members(page, w.website.id)
    await expect(settings.getByRole('button', { name: 'Leave List' })).toHaveCount(0)
    await settings.getByTestId('roster-leave').click()
    const confirm = page.getByTestId('project-departure-confirm')
    await expect(confirm).toContainText(`Leave "${w.projectName}"?`)
    await page.screenshot({ path: testInfo.outputPath('leave.png'), animations: 'disabled' })
    await confirm.getByTestId('project-departure-confirm-action').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    for (const list of [w.website, w.budget]) expect(await opens(member.request, list.id)).toBe(false)
    await gotoWithRetry(page, '/')
    await expect(page.getByText(w.website.name)).toHaveCount(0)
  } finally {
    await member.close()
  }
})

test('M1, M2, M8: moving a list out and back names who loses and gains it (ADEV-1582)', async ({ page, request, browser }, testInfo) => {
  const w = await launch(request)
  await addMember(request, w.website.id, OUTSIDER_EMAIL)
  const member = await seat(browser, 'project-member.json')
  const guest = await seat(browser, 'outsider.json')
  try {
    await gotoWithRetry(page, `/lists/${w.website.id}`)
    await gear(page).click()
    const settings = page.getByRole('dialog').first()
    await settings.getByRole('tab', { name: /^project & agents$/i }).click()
    const picker = settings.getByTestId('list-project-picker').getByRole('combobox')

    await picker.selectOption('')
    const line = page.getByTestId('access-change-line')
    await expect(line).toHaveText(`Will lose access: ${MEMBER}`)
    await page.screenshot({ path: testInfo.outputPath('move-out.png'), animations: 'disabled' })
    await page.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect.poll(() => opens(member.request, w.website.id)).toBe(false)
    expect(await opens(guest.request, w.website.id)).toBe(true)

    await picker.selectOption({ label: w.projectName })
    await expect(line).toHaveText(`Will get access: ${MEMBER}`)
    await page.screenshot({ path: testInfo.outputPath('move-in.png'), animations: 'disabled' })
    expect(await opens(member.request, w.website.id)).toBe(false)
    await page.getByTestId('move-into-project-confirm-action').click()
    await expect.poll(() => opens(member.request, w.website.id)).toBe(true)
  } finally {
    await member.close()
    await guest.close()
  }
})

test('project settings has the Members tab too: add, change and remove somebody in the whole project (ADEV-1632)', async ({ page, request, browser }, testInfo) => {
  const w = await launch(request)
  await gotoWithRetry(page, `/?project=${w.projectId}`)
  await expect(page.getByTestId('project-board')).toBeVisible()
  await gear(page).click()
  const settings = page.getByTestId('project-settings-dialog')
  await expect(settings.getByRole('tab', { name: 'Members', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(rowOf(settings, MEMBER)).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath('project-members.png'), animations: 'disabled' })

  await settings.getByTestId('list-members-invite').click()
  await settings.getByLabel('Email Address').fill(VIEWER_EMAIL)
  await expect(settings.getByText(`They'll see every list in ${w.projectName}, including lists added later.`)).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('project-add.png'), animations: 'disabled' })
  await settings.getByRole('button', { name: 'Send Invitation' }).click()
  await expect(rowOf(settings, NEWCOMER)).toHaveCount(1)
  const newcomer = await seat(browser, 'viewer.json')
  try {
    for (const list of [w.website, w.budget]) expect(await opens(newcomer.request, list.id)).toBe(true)

    await choose(page, settings, NEWCOMER, 'Make Admin')
    await expect.poll(() => roleInProject(request, w.projectId, VIEWER_EMAIL)).toBe('admin')

    await choose(page, settings, NEWCOMER, `Remove from ${w.projectName}`)
    await page.getByTestId('project-departure-confirm-action').click()
    await expect(page.getByTestId('project-departure-confirm')).toHaveCount(0)
    await expect(rowOf(settings, NEWCOMER)).toHaveCount(0)
    for (const list of [w.website, w.budget]) expect(await opens(newcomer.request, list.id)).toBe(false)
  } finally {
    await newcomer.close()
  }

  await settings.getByRole('tab', { name: 'Admin', exact: true }).click()
  await expect(settings.getByTestId('project-settings-name')).toHaveValue(w.projectName)
  await page.screenshot({ path: testInfo.outputPath('project-admin.png'), animations: 'disabled' })
})

test('I5: an invitation to the project waits there, and its role is changed or it is cancelled (ADEV-1582)', async ({ page, request }) => {
  const w = await launch(request)
  const email = `invited-${Date.now()}@example.test`
  await postJson(request, `/api/v1/projects/${w.projectId}/members`, { email, role: 'member' })
  const invitations = async () =>
    ((await (await request.get(`/api/v1/projects/${w.projectId}/members`)).json()) as { invitations: Array<{ email: string; role: string }> }).invitations
  const settings = await members(page, w.budget.id)
  await expect(rowOf(settings.getByTestId('roster-from-project'), email)).toContainText('Pending')
  await choose(page, settings, email, 'Make Admin')
  await expect.poll(invitations).toMatchObject([{ email, role: 'admin' }])
  await choose(page, settings, email, 'Cancel')
  await expect(rowOf(settings, email)).toHaveCount(0)
  expect(await invitations()).toEqual([])
})
