/**
 * Adding a task from every add field, on a desktop, an iPad and a phone (ADEV-982, ADEV-1466).
 *
 * A typed task must land in one list, one column and with one person, on screen and as saved. The
 * bugs it would have caught: a floating add field on a board, and a board add bar that added to the
 * wrong list. tests/rules/surface-matrix-names-every-surface.test.ts keeps ADD_SURFACES whole.
 */
import { test, expect } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { freshList, listTasks, postJson, readTask, row, seedTask } from './utils/v1-seed'
import { gotoWithRetry } from './utils/test-helpers'
import { ADD_SURFACES, type AddSurface } from './utils/surface-matrix'
import {
  boardColumn, columnAddField, findTask, isBoard, listAddField, open, savedTask, seed, wholeBoard, type Seed,
} from './utils/surface-fixtures'

/** What a task typed into each column is saved as. Inbox and Done are not roles (lib/project-status.ts). */
const COLUMNS = [
  ['inbox', { statusRole: null, completed: false }],
  ['ready', { statusRole: 'ready', completed: false }],
  ['doing', { statusRole: 'doing', completed: false }],
  ['done', { statusRole: null, completed: true }],
] as const

/** The surface, with a second list beside it that nothing typed here may reach. */
async function seedAddSurface(request: APIRequestContext, surface: AddSurface): Promise<{ s: Seed; otherId: string }> {
  const s = { ...(await seed(request, surface === 'project-board-flat' ? 'project-board' : surface)), surface }
  const other = await freshList(request, `Matrix other ${surface}`)
  if (surface.startsWith('project-board')) {
    const joined = await request.put(`/api/v1/lists/${other.id}`, { data: { projectId: s.projectId } })
    expect(joined.ok(), await joined.text()).toBeTruthy()
  }
  if (surface !== 'project-board-flat') return { s, otherId: other.id }
  // Any sort but List draws one board for the whole project. New tasks join its default list, so
  // make that the second list: the first one is where a board that ignores the choice would add.
  const saved = await request.put(`/api/v1/projects/${s.projectId}/board-rows`, { data: { sortBy: 'priority', defaultListId: other.id } })
  expect(saved.ok(), await saved.text()).toBeTruthy()
  return { s: { ...s, listId: other.id }, otherId: s.listId }
}

for (const surface of ADD_SURFACES) {
  test.describe(`surface: ${surface}`, () => {
    test(`an add field adds to this surface's list and column, and nowhere else (ADEV-982)`, async ({ page, request }, testInfo) => {
      const { s, otherId } = await seedAddSurface(request, surface)
      const me = ((await (await request.get('/api/auth/session')).json()) as { user: { id: string } }).user.id
      await open(page, s)
      if (surface === 'project-board-flat') await expect(page.getByTestId('project-board-flat')).toBeVisible()
      if (surface === 'project-board') await expect(page.getByTestId('project-board-flat')).toHaveCount(0)

      const expectSaved = async (title: string, saved: { statusRole: string | null; completed: boolean }) => {
        await savedTask(request, s.listId, title)
        // Polled: Done creates the task, then completes it in a second write.
        await expect.poll(async () => {
          const made = await findTask(request, s.listId, title)
          return {
            lists: made.lists.map(list => list.id),
            statusRole: made.statusRole ?? null,
            completed: made.completed,
            assigneeId: made.assigneeId,
          }
        }, { message: `${title}, as saved` }).toEqual({ lists: [s.listId], ...saved, assigneeId: me })
        expect((await listTasks(request, otherId)).map(task => task.title)).not.toContain(title)
      }

      if (!isBoard(surface)) {
        const title = `Typed ${surface} ${Date.now()}`
        await listAddField(page).fill(title)
        await listAddField(page).press('Enter')
        await expectSaved(title, { statusRole: null, completed: false })
        await expect(row(page, title)).toHaveCount(1)
        return
      }
      for (const [column, saved] of COLUMNS) {
        const title = `Typed ${surface} ${column} ${Date.now()}`
        const field = columnAddField(page, s, column)
        await field.fill(title)
        await field.press('Enter')
        await expectSaved(title, saved)
        // In its own column, and that is the only place on the board it is.
        await expect(boardColumn(page, s, column).getByText(title), `${title} is in the ${column} column`).toHaveCount(1)
        await expect(wholeBoard(page, s).getByText(title)).toHaveCount(1)
      }
      await page.screenshot({ path: testInfo.outputPath(`${surface}-added.png`) })
    })
  })
}

test.describe('panes and settings', () => {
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
    await expect.poll(async () => (await listTasks(request, s.listId)).some(task => task.title === title)).toBe(true)
    const made = await findTask(request, s.listId, title)
    expect((await readTask(request, made.id))?.dueDateTime).toContain('2031-03-14')
  })
})

test.describe('the add bar fits', () => {
  // The phone's bar set its own left and right edges and also took a full width from the project's
  // list, so there its right edge ran past the screen.
  for (const surface of ['list', 'project-list'] as const) {
    test(`a ${surface}'s bar stays inside the screen (ADEV-1530)`, async ({ page, request }, testInfo) => {
      const pinned = testInfo.project.name === 'surface-matrix-phone'
      const s = await seed(request, surface)
      await open(page, s)
      await expect(row(page, s.taskTitle)).toBeVisible()
      // The messages composer beside a list is a .quick-add too.
      const bar = page.locator(pinned ? '.quick-add-dock .quick-add' : '.quick-add:not(.composer-card)').locator('visible=true')
      await expect(bar).toHaveCount(1)
      await page.screenshot({ path: testInfo.outputPath(`${surface}-add-bar.png`) })
      const box = (await bar.boundingBox())!
      const gapRight = page.viewportSize()!.width - box.x - box.width
      expect(box.x, 'gap on the left').toBeGreaterThan(0)
      expect(gapRight, 'gap on the right').toBeGreaterThan(0)
      if (pinned) expect(gapRight, 'the same gap on both sides').toBeCloseTo(box.x, 0)
    })
  }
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
