/**
 * Who may do what on a list and its board, on a desktop, an iPad and a phone (ADEV-1466): a member
 * of a shared list, someone who can only read it, and an agent that is not connected.
 */
import { test, expect } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { OUTSIDER_EMAIL, PROJECT_MEMBER_EMAIL, addMember, detail, freshList, listTasks, postJson, readTask, row, seat, seedTask } from './utils/v1-seed'
import { gotoWithRetry } from './utils/test-helpers'
import { joinProject } from './utils/join-project'
import { SURFACES } from './utils/surface-matrix'
import { boardColumn, columnAddField, isBoard, isProject, listAddField, open, savedTask, seed, showView, wholeBoard, type Seed } from './utils/surface-fixtures'

/** A page signed in as another seat, on the device this project runs. */
async function seatPage(browser: Browser, file: string): Promise<Page> {
  return (await seat(browser, file)).newPage()
}

/** The surface, for someone who is not the owner: open() waits for the owner's gear. */
async function openShared(page: Page, s: Seed) {
  await gotoWithRetry(page, `/lists/${s.listId}`)
  if (!isBoard(s.surface)) return
  // The header offers the board once the list has loaded.
  await expect(page.getByTestId('header-view-rotator').first()).toBeVisible()
  await showView(page, 'board')
}

for (const surface of ['list', 'list-board'] as const) {
  test(`a member's task on a shared ${surface} lands in its column, and the owner sees it there (ADEV-1466)`, async ({ page, request, browser }) => {
    const s = await seed(request, surface)
    await addMember(request, s.listId, OUTSIDER_EMAIL)
    const member = await seatPage(browser, 'outsider.json')
    try {
      const memberId = ((await (await member.request.get('/api/auth/session')).json()) as { user: { id: string } }).user.id
      await openShared(member, s)
      const title = `Shared ${surface} ${Date.now()}`
      const field = isBoard(surface) ? columnAddField(member, s, 'doing') : listAddField(member)
      await field.fill(title)
      await field.press('Enter')

      const made = await savedTask(request, s.listId, title)
      expect({ lists: made.lists.map(list => list.id), statusRole: made.statusRole ?? null, assigneeId: made.assigneeId })
        .toEqual({ lists: [s.listId], statusRole: isBoard(surface) ? 'doing' : null, assigneeId: memberId })

      await open(page, s)
      for (const seen of [member, page]) {
        if (isBoard(surface)) {
          await expect(boardColumn(seen, s, 'doing').getByText(title)).toHaveCount(1)
          await expect(wholeBoard(seen, s).getByText(title)).toHaveCount(1)
        } else {
          await expect(row(seen, title)).toHaveCount(1)
        }
      }
    } finally {
      await member.context().close()
    }
  })

  test(`someone who can only read a ${surface} sees its tasks and no way to add or complete one (ADEV-1466)`, async ({ request, browser }) => {
    const s = await seed(request, surface)
    const shared = await request.put(`/api/v1/lists/${s.listId}`, { data: { privacy: 'PUBLIC' } })
    expect(shared.ok(), await shared.text()).toBeTruthy()
    const reader = await seatPage(browser, 'viewer.json')
    try {
      await openShared(reader, s)
      if (isBoard(surface)) {
        // The card is drawn, so the missing controls are an answer and not a wait.
        await expect(boardColumn(reader, s, 'inbox').getByText(s.taskTitle)).toHaveCount(1)
      } else {
        await expect(row(reader, s.taskTitle)).toHaveCount(1)
      }
      await expect(reader.getByPlaceholder(/^Add (a )?task/i)).toHaveCount(0)
      await expect(reader.getByRole('checkbox', { name: 'Mark complete' })).toHaveCount(0)
      await expect(reader.getByRole('button', { name: /^(Unassigned|Task options)$/ })).toHaveCount(0)

      // The server refuses too, whatever the page shows.
      expect((await reader.request.post('/api/v1/tasks', { data: { title: 'intruder', listIds: [s.listId] } })).status()).toBe(403)
      expect((await reader.request.put(`/api/v1/tasks/${s.taskId}`, { data: { completed: true } })).status()).toBe(403)
      expect((await listTasks(request, s.listId)).map(task => [task.title, task.completed])).toEqual([[s.taskTitle, false]])
    } finally {
      await reader.context().close()
    }
  })
}

for (const surface of SURFACES) {
  test(`a project member who is not on the list adds a task on its ${surface} (ADEV-1526)`, async ({ request, browser }, testInfo) => {
    const s = await seed(request, surface)
    // The plain list is in no project until it is given one.
    const projectId = s.projectId ??
      (await postJson<{ project: { id: string } }>(request, '/api/v1/projects/from-list', { listId: s.listId })).project.id
    await joinProject(request, projectId, PROJECT_MEMBER_EMAIL)
    const member = await seatPage(browser, 'project-member.json')
    try {
      if (isProject(surface)) {
        // The project's gear is its owner's, so open()'s wait does not fit a member.
        await gotoWithRetry(member, `/?project=${projectId}`)
        await expect(member.getByTestId('project-board')).toBeVisible()
        await showView(member, isBoard(surface) ? 'board' : 'list')
      } else {
        // A list in a project may open on its board, so the view is picked either way.
        await gotoWithRetry(member, `/lists/${s.listId}`)
        await expect(member.getByTestId('header-view-rotator').first()).toBeVisible()
        await showView(member, isBoard(surface) ? 'board' : 'list')
        await expect(wholeBoard(member, s)).toHaveCount(isBoard(surface) ? 1 : 0)
      }
      const title = `Member ${surface} ${Date.now()}`
      const field = isBoard(surface) ? columnAddField(member, s, 'doing') : listAddField(member)
      await expect(field).toBeVisible()
      await member.screenshot({ path: testInfo.outputPath(`${surface}-member.png`) })
      await field.fill(title)
      await field.press('Enter')

      const made = await savedTask(request, s.listId, title)
      expect({ lists: made.lists.map(list => list.id), statusRole: made.statusRole ?? null })
        .toEqual({ lists: [s.listId], statusRole: isBoard(surface) ? 'doing' : null })
      if (isBoard(surface)) await expect(boardColumn(member, s, 'doing').getByText(title)).toHaveCount(1)
      else await expect(row(member, title)).toHaveCount(1)
    } finally {
      await member.context().close()
    }
  })
}

test('an agent that is not connected is shown as such in the picker, and takes no work (ADEV-1466, ADEV-414)', async ({ browser }, testInfo) => {
  // The viewer seat: the owner's agents are changed by e2e/agents-connections-page.spec.ts.
  const page = await seatPage(browser, 'viewer.json')
  const { request } = page
  try {
    // Astrid runs it, and there is no provider key for it to run on.
    const mode = await request.put('/api/v1/users/me/agent-modes', { data: { agent: 'gemini', mode: 'api' } })
    expect(mode.ok(), await mode.text()).toBeTruthy()
    const { agents } = (await mode.json()) as { agents: Array<{ mailbox: string; email: string }> }
    const list = await freshList(request, 'Matrix agent')
    // A task's picker offers the list's members only (ADEV-1184).
    await addMember(request, list.id, agents.find(candidate => candidate.mailbox === 'gemini')!.email)
    const task = await seedTask(request, [list.id], `For an agent ${Date.now()}`, { assigneeId: null })

    await gotoWithRetry(page, `/lists/${list.id}`)
    await row(page, task.title).getByText(task.title).click()
    const field = detail(page).getByTestId('task-detail-assignee')
    await field.getByText('Unassigned', { exact: true }).click()
    const offered = page.waitForResponse(response => response.url().includes('/users/search') && response.url().includes('gemini'))
    await field.getByRole('textbox').fill('gemini')
    const { users } = (await (await offered).json()) as { users: Array<{ id: string; email: string; isConnected?: boolean }> }
    const agent = users.find(user => user.email.startsWith('gemini@'))
    expect(agent).toMatchObject({ isConnected: false })
    const status = field.getByText('Not connected')
    await expect(status).toBeVisible()
    await expect(field.getByRole('link', { name: 'Connect to use' })).toHaveAttribute('href', '/settings/agents-connections')
    await testInfo.attach('the picker', { body: await page.screenshot(), contentType: 'image/png' })

    // Picking it does nothing, and the server refuses it too.
    await status.click({ position: { x: 2, y: 2 } })
    await expect(status).toBeVisible()
    const refused = await request.put(`/api/v1/tasks/${task.id}`, { data: { assigneeId: agent!.id } })
    expect(refused.status()).toBe(422)
    expect(await refused.json()).toMatchObject({ code: 'AGENT_NOT_CONNECTED' })
    expect((await readTask(request, task.id))?.assigneeId).toBeNull()
  } finally {
    await page.context().close()
  }
})
