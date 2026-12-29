/**
 * The surfaces that refactors keep breaking, on a desktop, an iPad and a phone (ADEV-982).
 *
 * Every other signed-in spec runs on Desktop Chrome, and the unit tests render one component alone,
 * so neither can see a second surface drawing the same control, or a control missing from one
 * surface. This asserts what a person does on each centre surface, never a class name. It runs in
 * the `surface-matrix-*` projects (playwright.config.ts), one sign-in each.
 *
 * The bugs it would have caught: no sidebar button on a project's header, a doubled header, a
 * floating add field on a board, a board add bar that added to the wrong list, a settings modal that
 * would not scroll on an iPad, and closing a comment attachment closing the task.
 */
import { test, expect } from '@playwright/test'
import type { APIRequestContext, ElementHandle, Page } from '@playwright/test'
import { freshList, seedTask, postJson, readTask, row, detail, detailSettled } from './utils/v1-seed'
import { settled } from './utils/settled'
import { gotoWithRetry } from './utils/test-helpers'
import { SURFACES, type Surface } from './utils/surface-matrix'
import boardFixture from '../packages/astrid-rules/fixtures/board.json'

type Seed = { surface: Surface; listId: string; projectId: string | null; taskId: string; taskTitle: string }

const isProject = (surface: Surface) => surface.startsWith('project')
const isBoard = (surface: Surface) => surface.endsWith('board')

/** A list holding one task, put in a project for every surface but the plain list. */
async function seed(request: APIRequestContext, surface: Surface): Promise<Seed> {
  const list = await freshList(request, `Matrix ${surface}`)
  const taskTitle = `Seed ${surface} ${Date.now()}`
  const task = await seedTask(request, [list.id], taskTitle)
  let projectId: string | null = null
  if (surface !== 'list') {
    const { project } = await postJson<{ project: { id: string } }>(request, '/api/v1/projects/from-list', { listId: list.id })
    projectId = project.id
  }
  return { surface, listId: list.id, projectId, taskId: task.id, taskTitle }
}

/** List, or board: the icon toggle on a wide header, the rotator that cycles list, messages, board elsewhere. */
async function showView(page: Page, view: 'list' | 'board') {
  const rotator = page.getByTestId('header-view-rotator').first()
  if (await rotator.count()) {
    for (let step = 0; step < 3; step++) {
      const current = await rotator.getAttribute('data-current')
      if (current === view) break
      await rotator.click()
      // The click returns before the header redraws, so wait for the step to land.
      await expect(rotator).not.toHaveAttribute('data-current', current ?? '')
    }
    await expect(rotator).toHaveAttribute('data-current', view)
    return
  }
  await page.getByTestId('header-list-board-toggle').click()
  await page.getByTestId(`header-view-option-${view}`).click()
}

async function open(page: Page, s: Seed) {
  await gotoWithRetry(page, s.projectId && isProject(s.surface) ? `/?project=${s.projectId}` : `/lists/${s.listId}`)
  // A project is drawn once the projects have loaded, so wait for the board itself.
  if (isProject(s.surface)) await expect(page.getByTestId('project-board')).toBeVisible()
  // A named list has one gear and no funnel (ADEV-997); a project still draws both.
  await expect(isProject(s.surface) ? funnel(page) : gear(page)).toBeVisible()
  if (s.surface === 'list') return
  await showView(page, isBoard(s.surface) ? 'board' : 'list')
}

/** The column ids the surface draws an add bar for, by the test id each surface gives its bars. */
const barId = (s: Seed, column: string) => (isProject(s.surface) ? `project-board-add-${s.listId}-${column}` : `status-add-${column}`)

const sidebarToggle = (page: Page, name: 'Show sidebar' | 'Hide sidebar') => page.getByRole('button', { name, exact: true })
const gear = (page: Page) => page.getByRole('button', { name: /^(admin settings|project settings)$/i })
const funnel = (page: Page) => page.getByRole('button', { name: /^sort & filters$/i })

for (const surface of SURFACES) {
  test.describe(`surface: ${surface}`, () => {
    test(`the sidebar reopens from one control, and the header has one gear and one funnel (ADEV-982)`, async ({ page, request }) => {
      const s = await seed(request, surface)
      await open(page, s)

      // One of each, in one row, on every surface and every device.
      await expect(gear(page)).toHaveCount(1)
      if (isProject(surface)) {
        await expect(funnel(page)).toHaveCount(1)
        const [gearBox, funnelBox] = [await gear(page).boundingBox(), await funnel(page).boundingBox()]
        expect(Math.abs((gearBox?.y ?? 0) - (funnelBox?.y ?? 100))).toBeLessThan(8)
      } else {
        // A named list has one gear and no funnel (ADEV-997).
        await expect(funnel(page)).toHaveCount(0)
      }

      // A phone has a drawer, not a collapsible rail.
      if ((await sidebarToggle(page, 'Hide sidebar').count()) === 0) {
        await expect(sidebarToggle(page, 'Show sidebar')).toHaveCount(0)
        return
      }
      await expect(sidebarToggle(page, 'Show sidebar')).toHaveCount(0)
      await sidebarToggle(page, 'Hide sidebar').click()
      await expect(sidebarToggle(page, 'Hide sidebar')).toHaveCount(0)
      await expect(sidebarToggle(page, 'Show sidebar')).toHaveCount(1)
      await sidebarToggle(page, 'Show sidebar').click()
      await expect(sidebarToggle(page, 'Hide sidebar')).toHaveCount(1)
      await expect(sidebarToggle(page, 'Show sidebar')).toHaveCount(0)
    })

    test(`an add field adds to this surface's list and column, and nowhere else (ADEV-982)`, async ({ page, request }) => {
      const s = await seed(request, surface)
      const other = await freshList(request, `Matrix other ${surface}`)
      await open(page, s)
      const title = `Typed ${surface} ${Date.now()}`

      if (isBoard(surface)) {
        const field = page.getByTestId(barId(s, 'ready')).locator('textarea, input').first()
        await field.fill(title)
        await field.press('Enter')
      } else {
        const field = page.getByPlaceholder(/^Add (a )?task/i).locator('visible=true').first()
        await field.fill(title)
        await field.press('Enter')
      }

      await expect.poll(async () => {
        const created = await listTitles(request, s.listId)
        return created.includes(title)
      }).toBe(true)
      expect(await listTitles(request, other.id)).not.toContain(title)
      const made = await findTask(request, s.listId, title)
      expect(made.lists.map(l => l.id)).toEqual([s.listId])
      if (isBoard(surface)) {
        const column = page.getByTestId('project-status-board').or(page.getByTestId('project-board')).first()
        await expect(column.getByText(title)).toHaveCount(1)
      } else {
        await expect(row(page, title)).toHaveCount(1)
      }
    })

    test(`a task opens its details, and a card completes in two taps without opening them (ADEV-982, ADEV-977)`, async ({ page, request }) => {
      const s = await seed(request, surface)
      await open(page, s)

      if (isBoard(surface)) {
        const card = page.locator(`[data-testid$="${s.taskId}"], [data-task-id="${s.taskId}"]`).first()
        await expect(card).toBeVisible()
        // Tap 1: a card's mark ("U" or a face) opens the options sheet and completes nothing.
        await card.getByRole('button', { name: /^(Unassigned|Task options)$/ }).first().click()
        const markDone = page.getByTestId('task-options-complete')
        await expect(markDone).toBeVisible()
        expect((await readTask(request, s.taskId))?.completed).toBe(false)
        // Tap 2: Mark as done completes it, and nothing asks again.
        await markDone.click()
        await expect.poll(async () => (await readTask(request, s.taskId))?.completed).toBe(true)
        await expect(detail(page)).toHaveCount(0)
        return
      }
      await row(page, s.taskTitle).click()
      await expect(detail(page)).toBeVisible()
      await expect(page.getByTestId('task-detail-title')).toBeVisible()
    })
  })
}

test.describe('tasks that do not load', () => {
  // The app's service worker answers these fetches itself, out of page.route's reach.
  test.use({ serviceWorkers: 'block' })

  for (const surface of SURFACES) {
    test(`${surface}: one message with Retry, never an empty surface, then the task (ADEV-1332)`, async ({ page, request }) => {
      const s = await seed(request, surface)
      const tasksRead = /\/api\/v1\/tasks(\?|$)/
      await page.route(tasksRead, route => route.abort())
      await open(page, s)

      const failed = page.getByText("I couldn't load your tasks. Check your connection and try again.")
      await expect(failed).toHaveCount(1)
      const retry = page.getByRole('button', { name: 'Retry', exact: true })
      await expect(retry).toHaveCount(1)
      await expect(page.locator('.board-column')).toHaveCount(0)

      await page.unroute(tasksRead)
      await retry.click()
      await expect(failed).toHaveCount(0)
      await expect(page.getByText(s.taskTitle).locator('visible=true').first()).toBeVisible()
      if (isBoard(surface)) await expect(page.getByTestId(barId(s, 'ready'))).toBeAttached()
    })
  }
})

test.describe('task details', () => {
  // The app's service worker answers these fetches itself, out of page.route's reach.
  test.use({ serviceWorkers: 'block' })

  test('opening and closing a comment attachment leaves the details open (ADEV-883)', async ({ page, request }) => {
    const s = await seed(request, 'list')
    const comment = await postJson<{ comment: { id: string } }>(request, `/api/v1/tasks/${s.taskId}/comments`, { content: 'Look at this' })
    const file = { id: 'matrix-file', originalName: 'matrix.png', mimeType: 'image/png', fileSize: 70 }
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
    await page.route(`**/api/v1/secure-files/${file.id}?info=true`, route =>
      route.fulfill({ json: { url: png, fileName: file.originalName, mimeType: file.mimeType, fileSize: file.fileSize, expiresIn: 0 } }))
    // Blob storage is not there to upload to, so give the stored comment a file as the server sends
    // one: wherever the app reads the comment from, it gets the attachment.
    const withFile = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(withFile)
      if (value && typeof value === 'object') {
        const node = value as Record<string, unknown>
        const mapped = Object.fromEntries(Object.entries(node).map(([key, child]) => [key, withFile(child)]))
        return node.id === comment.comment.id ? { ...mapped, secureFiles: [file] } : mapped
      }
      return value
    }
    await page.route(/\/api\/v1\/tasks[/?]/, async route => {
      if (route.request().method() !== 'GET') return route.fallback()
      const response = await route.fetch()
      if (!response.headers()['content-type']?.includes('json')) return route.fulfill({ response })
      return route.fulfill({ response, json: withFile(await response.json()) })
    })

    await open(page, s)
    await row(page, s.taskTitle).click()
    await expect(detail(page)).toBeVisible()
    // The comment shows in the thread and in the activity list: either opens the viewer.
    const thumbnail = detail(page).getByAltText(file.originalName).filter({ visible: true }).first()
    // Forced: a one-pixel test picture never settles as "stable", and the click is still a real one.
    await thumbnail.click({ force: true })
    const viewer = page.getByRole('dialog', { name: file.originalName })
    await expect(viewer).toBeVisible()
    // Dismiss it the way a person does: a tap on the backdrop, outside the picture.
    await page.mouse.click(4, 4)
    await expect(viewer).toHaveCount(0)
    await expect(detail(page)).toBeVisible()
  })

  test('a spoken comment lands in the field from a mic inside it, and sends (ADEV-1352)', async ({ page, request }, testInfo) => {
    // A headless browser has no language pack, so the recogniser is a stand-in; the header, the
    // capability, the layout and the comment are the real ones.
    await page.addInitScript(() => {
      class Recognition {
        static available = async () => 'available'
        static install = async () => true
        // No private field: its compiled helper does not travel into the page.
        local = false
        get processLocally() { return this.local }
        set processLocally(value: boolean) { this.local = value }
        onresult: ((event: unknown) => void) | null = null
        onend: (() => void) | null = null
        start() { setTimeout(() => this.onresult?.({ results: [[{ transcript: 'spoken words' }]] }), 50) }
        stop() { this.onend?.() }
        abort() {}
      }
      Object.assign(window, { SpeechRecognition: Recognition })
      Object.defineProperty(navigator, 'userAgentData', { value: { brands: [{ brand: 'Google Chrome' }] } })
    })
    const s = await seed(request, 'list')
    await open(page, s)
    await row(page, s.taskTitle).click()
    await expect(detail(page)).toBeVisible()
    const allowsMic = await page.evaluate(() =>
      (document as unknown as { featurePolicy?: { allowsFeature(name: string): boolean } }).featurePolicy?.allowsFeature('microphone'))
    expect(allowsMic, "the site's Permissions-Policy blocks the microphone").not.toBe(false)

    const composer = page.getByTestId('comment-composer-card')
    const field = composer.getByRole('textbox')
    await field.fill('Typed and')
    const mic = composer.getByRole('button', { name: 'Comment by voice' })
    await expect(mic).toBeVisible()
    await detailSettled(page)
    const [inner, outer] = [(await mic.boundingBox())!, (await field.boundingBox())!]
    expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width + 1)
    expect(Math.abs(inner.y + inner.height / 2 - outer.y - outer.height / 2), 'the mic is centred on a one-line field').toBeLessThanOrEqual(1)
    await page.screenshot({ path: testInfo.outputPath('mic.png') })

    await mic.click()
    await expect(field).toHaveValue('Typed and spoken words')
    await expect(composer.getByRole('button', { name: 'Stop listening' })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('listening.png') })
    await composer.getByRole('button', { name: 'Send' }).click()
    await expect(field).toHaveValue('')
    await expect(mic).toBeVisible()
    await expect.poll(async () => {
      const response = await request.get(`/api/v1/tasks/${s.taskId}/comments`)
      return JSON.stringify(await response.json())
    }).toContain('Typed and spoken words')
  })

  test('your own checkbox completes in one tap, and "U" in two with no dialog (ADEV-977)', async ({ page, request }) => {
    const session = (await (await request.get('/api/auth/session')).json()) as { user: { id: string } }
    const list = await freshList(request, 'Matrix taps')
    const mine = await seedTask(request, [list.id], `Mine ${Date.now()}`, { assigneeId: session.user.id })
    const nobodys = await seedTask(request, [list.id], `Nobodys ${Date.now()}`, { assigneeId: null })
    await gotoWithRetry(page, `/lists/${list.id}`)

    await row(page, mine.title).click()
    await expect(detail(page)).toBeVisible()
    await detail(page).getByRole('checkbox', { name: 'Mark complete' }).first().click()
    await expect.poll(async () => (await readTask(request, mine.id))?.completed).toBe(true)
    await expect(page.getByTestId('task-options-complete')).toHaveCount(0)

    await gotoWithRetry(page, `/lists/${list.id}`)
    await row(page, nobodys.title).click()
    await expect(detail(page)).toBeVisible()
    await detail(page).getByRole('button', { name: 'Unassigned', exact: true }).first().click()
    const markDone = page.getByTestId('task-options-complete')
    await expect(markDone).toBeVisible()
    expect((await readTask(request, nobodys.id))?.completed).toBe(false)
    await markDone.click()
    await expect.poll(async () => (await readTask(request, nobodys.id))?.completed).toBe(true)
  })

  test('a link to a task opens its details, and closing them stays closed (ADEV-1322)', async ({ page, request }, testInfo) => {
    const s = await seed(request, 'list')
    await gotoWithRetry(page, `/lists/${s.listId}?task=${s.taskId}`)
    await expect(detail(page)).toBeVisible()
    await expect(page.getByTestId('task-detail-title')).toBeVisible()
    await testInfo.attach('the linked task', { body: await page.screenshot(), contentType: 'image/png' })
    if (testInfo.project.name !== 'surface-matrix-phone') return
    await page.getByRole('button', { name: 'Back to list' }).click()
    await expect(detail(page)).toHaveCount(0)
    await expect(row(page, s.taskTitle)).toBeVisible()
  })

  test('the board state picker shows the columns core says a board has',async ({ page, request }) => {
    const s = await seed(request, 'project-list')
    await open(page, s)
    await row(page, s.taskTitle).click()
    await expect(detail(page)).toBeVisible()
    const expected = boardFixture.configurations[0].columns.map(column => column.id).filter(id => id !== boardFixture.virtualDoneColumnId)
    const shown = await detail(page).locator('[data-testid^="task-detail-board-state-"]').evaluateAll(
      chips => chips.map(chip => chip.getAttribute('data-testid')!.replace('task-detail-board-state-', '')),
    )
    expect([...shown].sort()).toEqual([...expected].sort())
  })
})

test.describe('icon sizes', () => {
  /** Width of every icon in the buttons these match, by the button's name. */
  const iconWidths = (page: Page, selector: string) =>
    page.locator(selector).evaluateAll((buttons) => buttons.flatMap((button) => {
      const svg = button.querySelector('svg')
      // Laid-out width: a drawer sliding in scales what it draws.
      const width = svg?.getClientRects().length ? parseFloat(getComputedStyle(svg).width) : 0
      return width ? [{ name: button.getAttribute('aria-label') ?? button.getAttribute('title') ?? '', width: Math.round(width) }] : []
    }))

  test('header icons are drawn at 24 px, on the list and in task details (ADEV-1249)', async ({ page, request }, testInfo) => {
    const s = await seed(request, 'list-board')
    await open(page, s)
    await showView(page, 'list')
    const header = await iconWidths(page, '[data-settings-button], [data-testid="header-view-rotator"], [data-testid="header-show-messages"], button[aria-label="Hide sidebar"], button[aria-label="Search"]')
    expect(header.length).toBeGreaterThan(1)
    expect(header.filter((icon) => icon.width !== 24)).toEqual([])
    await page.screenshot({ path: testInfo.outputPath('list-header.png') })

    await row(page, s.taskTitle).click()
    await expect(page.getByRole('button', { name: /task actions/i })).toBeVisible()
    const details = await iconWidths(page, 'button[aria-label="Task actions"], button[aria-label="Back to list"]')
    expect(details.length).toBeGreaterThan(0)
    expect(details.filter((icon) => icon.width !== 24)).toEqual([])
    await page.screenshot({ path: testInfo.outputPath('task-details.png') })
  })
})

test.describe('choosing a list', () => {
  test('a project list opens on its board on a phone and an iPad on its side, and on rows on a desktop (ADEV-1240)', async ({ page, request }, testInfo) => {
    const s = await seed(request, 'project-list')
    // Not open(): that would pick the view, and this is about the view the list opens in.
    await gotoWithRetry(page, `/lists/${s.listId}`)
    const board = page.getByTestId('project-status-board')
    if (testInfo.project.name === 'surface-matrix-desktop') {
      await expect(row(page, s.taskTitle)).toBeVisible()
      // The control is drawn only once the list's board is there to switch to.
      await expect(page.getByTestId('header-view-rotator').first()).toHaveAttribute('data-current', 'list')
      await expect(board).toHaveCount(0)
    } else {
      await expect(board).toBeVisible()
      await expect(board.getByText(s.taskTitle).first()).toBeVisible()
    }
    await testInfo.attach('the view the list opened in', { body: await page.screenshot(), contentType: 'image/png' })
  })
})

test.describe('the empty state\'s speech bubble', () => {
  for (const surface of ['list', 'list-board', 'project-board'] as const) {
    test(`its tail is one shape at the bubble's middle, on the ${surface} (ADEV-1360)`, async ({ page, request }, testInfo) => {
      const s = await seed(request, surface)
      // A plain list has to be empty to show it; a board's other columns already are.
      if (surface === 'list') expect((await request.delete(`/api/v1/tasks/${s.taskId}`)).ok()).toBe(true)
      await open(page, s)
      const area = surface === 'list' ? page.locator('#task_list_area') : page.getByTestId(surface === 'project-board' ? 'project-board' : 'project-status-board')
      const messages = area.getByTestId('empty-state').locator('p.empty-state-message')
      await expect(messages.first()).toBeVisible()
      await messages.first().scrollIntoViewIfNeeded()
      const measured = await messages.evaluateAll(all => all.map(message => {
        const middle = (el: Element) => {
          const box = el.getBoundingClientRect()
          return box.top + box.height / 2
        }
        const bubble = message.parentElement as HTMLElement
        const pieces = Array.from(bubble.querySelectorAll(':scope > [aria-hidden="true"]'))
        return pieces.map(piece => Math.round((middle(piece) - middle(bubble)) * 10) / 10)
      }))
      await page.screenshot({ path: testInfo.outputPath('empty-state.png'), animations: 'disabled' })
      expect(measured.length).toBeGreaterThan(0)
      for (const offsets of measured) {
        expect(offsets, 'the outline and the fill').toHaveLength(2)
        expect(offsets.filter(px => Math.abs(px) > 0.5), `px from the bubble's middle: ${offsets.join(', ')}`).toEqual([])
      }
    })
  }
})

test.describe('a project\'s Sort & Filters', () => {
  test('offers every filter, narrows the project, and is still set after a reload (ADEV-1442)', async ({ page, request }, testInfo) => {
    const s = await seed(request, 'project-board')
    const urgent = await seedTask(request, [s.listId], `Urgent ${Date.now()}`, { priority: 3 })
    await open(page, s)
    // One phone column at a time, so this asks which cards are drawn, not which are on screen.
    const card = (title: string) => page.getByTestId('project-board').getByText(title)
    await expect(card(s.taskTitle)).toHaveCount(1)

    await funnel(page).click()
    const rows = ['sort-by', 'show-tasks', 'priority-filter', 'due-date-filter', 'assignee-filter', 'assigned-by-filter', 'repeating-filter', 'in-lists']
    for (const id of rows) {
      const picker = page.getByTestId(`project-${id}-row`).getByRole('combobox')
      await picker.scrollIntoViewIfNeeded()
      await expect(picker).toBeInViewport({ ratio: 1 })
    }
    await page.getByTestId('project-sort-by-row').scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('project-sort-and-filters-open.png'), animations: 'disabled' })
    const saved = page.waitForResponse(response => response.url().includes('/board-rows') && response.request().method() === 'PUT')
    await page.getByTestId('project-priority-filter-row').getByRole('combobox').click()
    await page.getByRole('option', { name: /highest/i }).click()
    expect((await saved).ok()).toBe(true)
    await expect(page.getByRole('listbox')).toHaveCount(0)
    await page.getByTestId('settings-modal-card').evaluate(sheet => Promise.all(sheet.getAnimations().map(animation => animation.finished)))
    await page.screenshot({ path: testInfo.outputPath('project-sort-and-filters.png') })
    await page.keyboard.press('Escape')

    await expect(card(s.taskTitle)).toHaveCount(0)
    await expect(card(urgent.title)).toHaveCount(1)
    await page.reload()
    await expect(page.getByTestId('list-sort-filters-on')).toBeVisible()
    await expect(card(urgent.title)).toHaveCount(1)
    await expect(card(s.taskTitle)).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('project-filtered.png') })
  })

  test('hides a board state, and still does after a reload (ADEV-1443)', async ({ page, request }, testInfo) => {
    const s = await seed(request, 'project-board')
    const waiting = await seedTask(request, [s.listId], `Doing ${Date.now()}`, { statusRole: 'doing' })
    await open(page, s)
    const card = (title: string) => page.getByTestId('project-board').getByText(title)
    await expect(card(waiting.title)).toHaveCount(1)

    await funnel(page).click()
    const row = page.getByTestId('project-status-filter-row')
    await row.scrollIntoViewIfNeeded()
    await row.getByRole('button').click()
    const saved = page.waitForResponse(response => response.url().includes('/board-rows') && response.request().method() === 'PUT')
    await page.getByRole('menuitemcheckbox', { name: 'Doing' }).click()
    expect((await saved).ok()).toBe(true)
    await page.getByTestId('settings-modal-card').evaluate(sheet => Promise.all(sheet.getAnimations().map(animation => animation.finished)))
    await page.screenshot({ path: testInfo.outputPath('project-board-state.png') })
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menuitemcheckbox')).toHaveCount(0)

    await expect(card(waiting.title)).toHaveCount(0)
    await page.reload()
    await expect(page.getByTestId('list-sort-filters-on')).toBeVisible()
    await expect(card(s.taskTitle)).toHaveCount(1)
    await expect(card(waiting.title)).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('project-board-state-hidden.png') })
  })
})

test.describe('a board column\'s header', () => {
  for (const surface of ['list-board', 'project-board'] as const) {
    test(`is as tall as its text on a phone, and one height side by side, on the ${surface} (ADEV-1325)`, async ({ page, request }, testInfo) => {
      const s = await seed(request, surface)
      await open(page, s)
      const headers = page.locator('.board-column-header')
      await expect(headers.first()).toBeVisible()
      const measured = await headers.evaluateAll(all => all.map(header => {
        const style = getComputedStyle(header)
        const height = header.getBoundingClientRect().height
        const content = Math.max(...Array.from(header.children).map(child => child.getBoundingClientRect().height))
        return { height: Math.round(height), spare: Math.round(height - content - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) }
      }))
      await page.screenshot({ path: testInfo.outputPath('board.png') })
      expect(measured.length).toBeGreaterThan(3)
      if (testInfo.project.name === 'surface-matrix-phone') {
        const spare = measured.map(header => header.spare)
        expect(spare.filter(px => px > 1), `empty space under each header's text: ${spare.join(', ')}`).toEqual([])
      } else {
        const heights = measured.map(header => header.height)
        expect(new Set(heights).size, `header heights ${heights.join(', ')}`).toBe(1)
      }
    })
  }
})

test.describe('the project board is each list\'s own board', () => {
  // Jon, 2026-12-26: "Column width isn't matched to the list board… It should just reuse it. It also
  // snaps separately to the list name block from the board when swiping vertically."
  test('same column widths, sideways snap and one list per screen as the list board (ADEV-1270)', async ({ page, request }, testInfo) => {
    test.skip(testInfo.project.name === 'surface-matrix-phone', 'a phone shows one column on both boards')
    const s = await seed(request, 'project-board')
    const second = await freshList(request, 'Matrix second lane')
    const joined = await request.put(`/api/v1/lists/${second.id}`, { data: { projectId: s.projectId } })
    expect(joined.ok(), await joined.text()).toBeTruthy()

    // The list board first: it is the reference.
    await open(page, { ...s, surface: 'list-board' })
    const measure = (selector: string) => page.locator(selector).evaluateAll(columns =>
      columns.map(column => {
        const box = column.getBoundingClientRect()
        return { left: Math.round(box.left), width: Math.round(box.width) }
      }))
    await expect(page.getByTestId('project-status-board')).toBeVisible()
    const reference = await measure('[data-testid="project-status-board"] .board-column')
    expect(reference.length).toBeGreaterThan(3)

    await open(page, s)
    const lane = page.getByTestId(`project-board-row-${s.listId}`)
    await expect(lane).toBeVisible()
    await expect(page.getByTestId(`project-board-row-${second.id}`)).toBeAttached()
    expect(await measure(`[data-testid="project-board-row-${s.listId}"] .board-column`)).toEqual(reference)

    // Every column's header is one height, so the cards below start on one line: a description that
    // wraps must not make its column's header taller than Done's, which has none.
    const headerHeights = await page.locator(`[data-testid="project-board-row-${s.listId}"] .board-column-header`)
      .evaluateAll(headers => headers.map(el => Math.round(el.getBoundingClientRect().height)))
    expect(headerHeights.length).toBe(reference.length)
    expect(new Set(headerHeights).size, `header heights ${headerHeights.join(', ')}`).toBe(1)

    // The list's name stays put while its columns go by.
    const header = page.getByTestId(`project-board-row-header-${s.listId}`)
    // Oldest list on top on every visit: with the other one there, the scroll below also moves down a list (ADEV-1277).
    const laneOrder = await page.locator('[data-testid^="project-board-row-header-"]').evaluateAll(names =>
      names.map(name => name.getAttribute('data-testid')!.replace('project-board-row-header-', '')))
    expect(laneOrder, 'oldest list first').toEqual([s.listId, second.id])
    const headerBefore = (await header.boundingBox())!
    const columns = lane.locator('.board-column')
    await columns.last().evaluate(el => el.scrollIntoView({ inline: 'end', block: 'nearest', behavior: 'instant' }))
    await expect(columns.last()).toBeInViewport({ ratio: 0.9 })
    const headerAfter = (await header.boundingBox())!
    expect(Math.abs(headerAfter.x - headerBefore.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(headerAfter.y - headerBefore.y)).toBeLessThanOrEqual(1)

    // A small push up or down settles on a whole list, name included, and never on the columns alone.
    const scroller = page.getByTestId('project-board-scroller')
    for (const nudge of [40, 80, 200]) {
      await scroller.evaluate(el => el.scrollTo({ top: 0, behavior: 'instant' }))
      await scroller.evaluate((el, top) => el.scrollBy({ top, behavior: 'instant' }), nudge)
      await expect.poll(() => scroller.evaluate(el => {
        const top = el.getBoundingClientRect().top
        return Math.min(...Array.from(el.querySelectorAll('[data-testid^="project-board-row-header-"]'))
          .map(name => Math.abs(name.getBoundingClientRect().top - top)))
      }), { message: `after a ${nudge}px push a list's name is at the top` }).toBeLessThanOrEqual(1)
    }
    // One list fills the screen: the next one starts where it ends.
    const laneBox = (await lane.boundingBox())!
    const scrollerBox = (await scroller.boundingBox())!
    expect(Math.abs(laneBox.height - scrollerBox.height)).toBeLessThanOrEqual(1)
  })
})

test.describe('panes and settings', () => {
  test('the messages pane hides and shows where the layout offers it (ADEV-966)', async ({ page, request }) => {
    const s = await seed(request, 'list')
    await open(page, s)
    const hide = page.getByRole('button', { name: 'Hide messages', exact: true })
    if ((await hide.count()) === 0) {
      // A phone reaches messages by cycling the header view instead.
      await showView(page, 'list')
      await expect(page.getByRole('button', { name: 'Show messages', exact: true })).toHaveCount(1)
      return
    }
    await hide.click()
    await expect(hide).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Show messages', exact: true })).toHaveCount(1)
    await page.getByRole('button', { name: 'Show messages', exact: true }).click()
    await expect(hide).toHaveCount(1)
  })

  // The one bottom sheet (ADEV-1088): Sort & Filters on a project is a sheet on every device.
  test('a sheet opens with a translucent backdrop, drags down to dismiss and closes on a backdrop tap (ADEV-1088)', async ({ page, request }) => {
    const s = await seed(request, 'project-board')
    await open(page, s)
    const sheetCard = page.getByTestId('settings-modal-card')
    const backdrop = page.getByTestId('settings-modal-card-backdrop')

    await funnel(page).click()
    await expect(sheetCard).toBeVisible()
    const dim = Number(await backdrop.evaluate(el => getComputedStyle(el).opacity))
    expect(dim, 'the backdrop must be visibly translucent, not solid or absent').toBeGreaterThan(0)
    expect(dim).toBeLessThan(0.5)

    // Drag the handle down past half the sheet's height.
    const handle = page.getByTestId('settings-modal-card-handle')
    const hb = (await handle.boundingBox())!
    const height = (await sheetCard.boundingBox())!.height
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
    await page.mouse.down()
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 + height * 0.7, { steps: 8 })
    await page.mouse.up()
    await expect(sheetCard).toHaveCount(0)

    // And a tap on the backdrop, above the sheet.
    await funnel(page).click()
    await expect(sheetCard).toBeVisible()
    await page.mouse.click(5, 5)
    await expect(sheetCard).toHaveCount(0)
  })

  // Quick add's sheet holds a field. A keyboard shrinks the viewport under it, and neither that nor
  // the focus may close the sheet, push it off screen or lose what was typed (ADEV-1088).
  test('typing in a field inside a sheet survives the keyboard, and the task gets the value (ADEV-1088)', async ({ page, request }) => {
    const s = await seed(request, 'list')
    await open(page, s)
    const viewport = page.viewportSize()!
    const title = `Sheet typed ${Date.now()}`
    const composer = page.getByPlaceholder(/^Add (a )?task/i).locator('visible=true').first()
    await composer.fill(title)
    await page.getByRole('button', { name: 'Select priority or assignee', exact: true }).locator('visible=true').first().click()
    const sheetCard = page.getByTestId('priority-assignee-sheet')
    await expect(sheetCard).toBeVisible()

    const field = page.getByTestId('quick-add-due-date')
    await field.focus()
    await page.setViewportSize({ width: viewport.width, height: 420 })
    await expect(field).toBeFocused()
    await field.fill('2031-03-14')
    await expect(field).toHaveValue('2031-03-14')
    await expect(field).toBeInViewport()
    // Polled: the sheet may still be sliding in.
    await expect.poll(async () => {
      const box = (await sheetCard.boundingBox())!
      return box.y >= 0 && box.y + box.height <= 420
    }).toBe(true)

    await page.setViewportSize(viewport)
    await page.mouse.click(5, 5)
    await expect(sheetCard).toHaveCount(0)
    await expect(composer).toHaveValue(title)
    await composer.press('Enter')
    await expect.poll(async () => (await listTasksOf(request, s.listId)).some(task => task.title === title)).toBe(true)
    const made = await findTask(request, s.listId, title)
    expect((await readTask(request, made.id))?.dueDateTime).toContain('2031-03-14')
  })

  for (const surface of ['list', 'project-list'] as const) {
    test(`${surface} header menu sits over the task checkboxes, before and after first load (ADEV-1169)`, async ({ page, request }) => {
      const s = await seed(request, surface)
      await open(page, s)
      const hamburger = page.locator('[data-hamburger-button]').first()
      const checkbox = row(page, s.taskTitle).locator('.w-leading-control').first()
      await expect(checkbox).toBeVisible()
      // A wide layout has the sidebar and no hamburger in the header; only the bar layouts draw one.
      test.skip((await hamburger.count()) === 0, 'this layout has no header menu')
      await expect(hamburger).toBeVisible()
      const centre = async (locator: typeof hamburger) => {
        const box = (await locator.boundingBox())!
        return box.x + box.width / 2
      }
      const before = (await centre(hamburger)) - (await centre(checkbox))
      await page.waitForTimeout(2500)
      const after = (await centre(hamburger)) - (await centre(checkbox))
      expect(Math.abs(before), `hamburger is ${before}px off the checkboxes at first paint`).toBeLessThanOrEqual(1)
      expect(Math.abs(after), `hamburger is ${after}px off the checkboxes once settled`).toBeLessThanOrEqual(1)
    })
  }

  for (const surface of ['list', 'project-board'] as const) {
    test(`${surface} settings scroll by touch (ADEV-982)`, async ({ page, request }) => {
      const s = await seed(request, surface)
      // Short enough that no settings body fits, so the body has to scroll.
      const viewport = page.viewportSize()!
      await page.setViewportSize({ width: viewport.width, height: 420 })
      await open(page, s)
      await gear(page).click()
      const card = page.getByTestId('settings-modal-card').or(page.getByTestId('project-settings-dialog')).first()
      await expect(card).toBeVisible()

      const scroller = await card.evaluateHandle(root => {
        const candidates = [root, ...root.querySelectorAll<HTMLElement>('*')]
        return candidates.find(el => {
          const overflow = getComputedStyle(el).overflowY
          return (overflow === 'auto' || overflow === 'scroll') && el.scrollHeight > el.clientHeight + 20
        }) ?? null
      })
      const element = scroller.asElement() as ElementHandle<HTMLElement> | null
      expect(element, 'the settings body has nothing to scroll at 420px tall').not.toBeNull()
      const box = (await element!.boundingBox())!
      // A finger drag, as a touch screen sends it (a wheel or scrollTo would scroll a body no finger can).
      const client = await page.context().newCDPSession(page)
      const x = Math.round(box.x + box.width / 2)
      const y = Math.round(box.y + box.height / 2)
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      for (let step = 1; step <= 10; step++) {
        await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - step * 15 }] })
      }
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect.poll(() => element!.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    })
  }
})

async function listTitles(request: APIRequestContext, listId: string): Promise<string[]> {
  return (await listTasksOf(request, listId)).map(task => task.title)
}

async function listTasksOf(request: APIRequestContext, listId: string) {
  const response = await request.get(`/api/v1/tasks?listId=${listId}`)
  expect(response.ok()).toBeTruthy()
  return ((await response.json()) as { tasks: Array<{ id: string; title: string; lists: Array<{ id: string }> }> }).tasks
}

async function findTask(request: APIRequestContext, listId: string, title: string) {
  const task = (await listTasksOf(request, listId)).find(candidate => candidate.title === title)
  expect(task, `no task titled ${title} in the list`).toBeTruthy()
  return task!
}

test.describe('the notifications list', () => {
  // The app's service worker answers these fetches itself, out of page.route's reach.
  test.use({ serviceWorkers: 'block' })

  test('reads like comments: their text size, the title on up to two lines, the time under it, and room (ADEV-1432)', async ({ page }, testInfo) => {
    const kinds = ['commented', 'replied', 'mentioned', 'assigned', 'status_changed', 'completed', 'agent_quiet', 'commented']
    const long = 'Plan the summer trip with everyone, book the trains, and ask the neighbours about feeding the cat while the house is empty'
    await page.route(/\/api\/v1\/notifications/, route => route.fulfill({
      json: {
        unreadCount: 2,
        notifications: kinds.map((kind, i) => ({
          id: `matrix-${i}`, kind, readAt: i < 2 ? null : '2026-12-28T12:00:00.000Z', createdAt: '2026-12-28T12:00:00.000Z',
          actor: { id: 'matrix-sam', name: 'Sam Rivera' },
          task: { id: `matrix-task-${i}`, identifier: `MTX-${i + 1}`, title: i === 0 ? long : 'Water the plants', completed: false },
        })),
      },
    }))
    await gotoWithRetry(page, '/')
    const bell = page.getByTitle('Notifications').locator('visible=true').first()
    const menu = page.locator('[data-hamburger-button]').locator('visible=true').first()
    await expect(bell.or(menu).first()).toBeVisible()
    if (await menu.count()) await menu.click()
    await bell.click()

    const popover = page.getByRole('dialog').filter({ hasText: 'Mark all read' })
    const rows = popover.getByRole('link')
    await expect(rows).toHaveCount(kinds.length)
    await settled(popover, 'the notifications popover') // the popover zooms in; measure it settled
    await page.screenshot({ path: testInfo.outputPath('notifications.png') })

    const measured = await rows.first().evaluate(link => {
      const style = getComputedStyle(link)
      return {
        body: getComputedStyle(document.documentElement).getPropertyValue('--astrid-type-comfortable-body-size').trim(),
        padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
        lines: Array.from(link.querySelectorAll('div')).filter(el => !el.children.length).map(el => {
          const box = el.getBoundingClientRect()
          const text = getComputedStyle(el)
          return { size: text.fontSize, top: box.top, bottom: box.bottom, tall: Math.round(box.height / parseFloat(text.lineHeight)) }
        }),
      }
    })
    const [what, title, time] = measured.lines
    expect([what.size, title.size], 'the size a task comment is drawn at').toEqual([measured.body, measured.body])
    expect(title.tall, 'a long title takes two lines, and no more').toBe(2)
    expect(time.top, 'the time is under the title').toBeGreaterThanOrEqual(title.bottom)
    expect(measured.padding).toEqual(['16px', '20px', '16px', '20px'])

    const insideScreen = async () => {
      const box = (await popover.boundingBox())!
      const screen = page.viewportSize()!
      return box.x >= 0 && box.y >= 0 && box.x + box.width <= screen.width && box.y + box.height <= screen.height
    }
    expect(await insideScreen()).toBe(true)
    await expect(rows.nth(4), 'about five rows show').toBeInViewport({ ratio: 0.5 })

    // A short screen: the list gives way and scrolls, so its last row can still be reached.
    await page.setViewportSize({ width: page.viewportSize()!.width, height: 480 })
    await expect.poll(insideScreen).toBe(true)
    await rows.last().scrollIntoViewIfNeeded()
    await expect(rows.last()).toBeInViewport({ ratio: 0.9 })
  })
})

test.describe('the phone add bar', () => {
  for (const theme of ['ocean', 'light', 'dark']) {
    test(`no task shows through or below it in ${theme} (ADEV-1175)`, async ({ page, request }, testInfo) => {
      test.skip(testInfo.project.name !== 'surface-matrix-phone', 'only the phone pins the bar over the list')
      const list = await freshList(request, 'Matrix add bar')
      await Promise.all(Array.from({ length: 14 }, (_, i) => seedTask(request, [list.id], `Behind the bar ${i}`)))
      await gotoWithRetry(page, `/lists/${list.id}`)
      await expect(row(page, 'Behind the bar 0')).toHaveCount(1)
      await page.evaluate(name => {
        document.documentElement.classList.remove('ocean', 'light', 'dark')
        document.documentElement.classList.add(name)
      }, theme)
      const bar = page.locator('.quick-add').first()
      await expect(bar).toBeInViewport()

      // The same pixels with and without the rows behind: nothing of a row may reach the eye.
      // Hiding keeps the layout, so only what shows through can differ. Left of the bar's rounded
      // corner is excluded; from its middle to the foot of the screen nothing may show.
      const box = (await bar.boundingBox())!
      const viewport = page.viewportSize()!
      const clip = { x: 0, y: box.y + box.height / 2, width: viewport.width, height: viewport.height - box.y - box.height / 2 }
      const inside = { x: box.x + 16, y: box.y + 2, width: box.width - 32, height: box.height - 4 }
      const shoot = (area: typeof clip) => page.screenshot({ clip: area, animations: 'disabled', caret: 'hide' })
      const withRows = [await shoot(inside), await shoot(clip)]
      await page.addStyleTag({ content: '.task-card { visibility: hidden !important } .task-card * { visibility: hidden !important }' })
      const without = [await shoot(inside), await shoot(clip)]
      await testInfo.attach('add bar', { body: withRows[1], contentType: 'image/png' })
      expect(withRows[0].equals(without[0]), 'a task shows through the bar').toBe(true)
      expect(withRows[1].equals(without[1]), 'a task shows below the bar').toBe(true)
    })
  }
})
