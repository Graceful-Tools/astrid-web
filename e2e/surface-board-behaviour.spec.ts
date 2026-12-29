/**
 * What a board does, the same on all three layouts: a list's own board, a project's board with a
 * row per list, and a project's one flat board. On a desktop, an iPad and a phone (ADEV-1477).
 *
 * Written against the three separate renderers and unchanged by their move to one, so a difference
 * here is a regression. Which column a typed task lands in is e2e/surface-add-task.spec.ts.
 */
import { test, expect } from '@playwright/test'
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { OUTSIDER_EMAIL, addMember, detail, seedTask } from './utils/v1-seed'
import { BOARD_LAYOUTS, type BoardLayout } from './utils/surface-matrix'
import { boardColumn, findTask, open, seed, type Column, type Seed } from './utils/surface-fixtures'

async function seedBoard(request: APIRequestContext, layout: BoardLayout): Promise<Seed> {
  const s = { ...(await seed(request, layout === 'project-board-flat' ? 'project-board' : layout)), surface: layout }
  if (layout === 'project-board-flat') {
    // Any sort but List draws one board for the whole project.
    const saved = await request.put(`/api/v1/projects/${s.projectId}/board-rows`, { data: { sortBy: 'priority' } })
    expect(saved.ok(), await saved.text()).toBeTruthy()
  }
  return s
}

async function openBoard(page: Page, s: Seed) {
  await open(page, s)
  await expect(page.getByTestId('project-board-flat')).toHaveCount(s.surface === 'project-board-flat' ? 1 : 0)
}

async function update(request: APIRequestContext, taskId: string, data: Record<string, unknown>) {
  const response = await request.put(`/api/v1/tasks/${taskId}`, { data })
  expect(response.ok(), await response.text()).toBeTruthy()
}

const cardIn = (column: Locator, taskId: string) => column.locator(`[data-task-id="${taskId}"]`)
const cardIds = (column: Locator) =>
  column.locator('.board-card').evaluateAll(cards => cards.map(card => card.getAttribute('data-task-id')))

/** The drag's own events: the columns are rarely all on screen, and a phone shows one. */
async function dropOn(page: Page, card: Locator, column: Locator) {
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
  await card.dispatchEvent('dragstart', { dataTransfer })
  await column.dispatchEvent('dragenter', { dataTransfer })
  await column.dispatchEvent('dragover', { dataTransfer })
  await column.dispatchEvent('drop', { dataTransfer })
}

for (const layout of BOARD_LAYOUTS) {
  test.describe(`board: ${layout}`, () => {
    test('Done shows its period, newest first, and All time shows the rest (ADEV-1477)', async ({ page, request }) => {
      const s = await seedBoard(request, layout)
      // One at a time: a project's first tasks made at once can cost another project its key (ADEV-1495).
      const older = await seedTask(request, [s.listId], 'Done older')
      const newer = await seedTask(request, [s.listId], 'Done newer')
      const old = await seedTask(request, [s.listId], 'Done old')
      await update(request, older.id, { completed: true })
      await update(request, newer.id, { completed: true })
      await update(request, old.id, { completed: true, completedAt: '2020-01-15T12:00:00.000Z' })

      await openBoard(page, s)
      const done = boardColumn(page, s, 'done')
      await expect.poll(() => cardIds(done)).toEqual([newer.id, older.id])
      await expect(done.getByTestId('board-done-since-count')).toHaveText('2')

      await done.getByTestId('board-done-since-trigger').click()
      await page.getByTestId('board-done-since-all_time').click()
      await expect.poll(() => cardIds(done)).toEqual([newer.id, older.id, old.id])
      await expect(done.getByTestId('board-done-since-count')).toHaveText('3')
    })

    test('a card that needs a person comes first, whatever the sort (ADEV-1477)', async ({ page, request }) => {
      const s = await seedBoard(request, layout)
      await addMember(request, s.listId, OUTSIDER_EMAIL)
      const { members } = (await (await request.get(`/api/v1/lists/${s.listId}/members`)).json()) as { members: Array<{ id: string; email: string }> }
      const other = members.find(member => member.email === OUTSIDER_EMAIL)!
      const asked = await seedTask(request, [s.listId], 'Asked', { priority: 0 })
      const urgent = await seedTask(request, [s.listId], 'Urgent', { priority: 3 })
      // Giving an Inbox task to somebody else asks them something (lib/task-attention.ts).
      await update(request, asked.id, { assigneeId: other.id })

      await openBoard(page, s)
      const inbox = boardColumn(page, s, 'inbox')
      await expect.poll(async () => (await cardIds(inbox)).slice(0, 2)).toEqual([asked.id, urgent.id])
      await expect(cardIn(inbox, s.taskId)).toHaveCount(1)
    })

    test('a drop moves the card to that column, and saves it (ADEV-1477)', async ({ page, request }) => {
      const s = await seedBoard(request, layout)
      await openBoard(page, s)
      const steps: Array<[Column, Column, { statusRole: string | null; completed: boolean }]> = [
        ['inbox', 'ready', { statusRole: 'ready', completed: false }],
        ['ready', 'done', { statusRole: null, completed: true }],
        ['done', 'inbox', { statusRole: null, completed: false }],
      ]
      for (const [from, to, saved] of steps) {
        await dropOn(page, cardIn(boardColumn(page, s, from), s.taskId), boardColumn(page, s, to))
        await expect(cardIn(boardColumn(page, s, to), s.taskId)).toHaveCount(1)
        await expect(cardIn(boardColumn(page, s, from), s.taskId)).toHaveCount(0)
        await expect.poll(async () => {
          const task = await findTask(request, s.listId, s.taskTitle)
          return { statusRole: task.statusRole ?? null, completed: task.completed }
        }).toEqual(saved)
      }
    })

    test("a card's mark opens its options, and a column picked there moves it (ADEV-1477)", async ({ page, request }) => {
      const s = await seedBoard(request, layout)
      await openBoard(page, s)
      const card = cardIn(boardColumn(page, s, 'inbox'), s.taskId)
      await card.scrollIntoViewIfNeeded()
      await card.getByRole('button', { name: /^(Unassigned|Task options)$/ }).first().click()
      await page.getByRole('group', { name: 'Board state' }).getByRole('button', { name: 'Doing' }).click()
      await expect(cardIn(boardColumn(page, s, 'doing'), s.taskId)).toHaveCount(1)
      await expect.poll(async () => (await findTask(request, s.listId, s.taskTitle)).statusRole).toBe('doing')
      // The sheet acted on the card; its details never opened.
      await expect(detail(page)).toHaveCount(0)
    })

    test('a click opens a card; Ctrl adds one from any column, and dragging one carries them (ADEV-1477)', async ({ page, request }, testInfo) => {
      test.skip(testInfo.project.name === 'surface-matrix-phone', 'a phone has no modifier keys')
      const s = await seedBoard(request, layout)
      const ready = await seedTask(request, [s.listId], 'Second pick', { statusRole: 'ready' })
      await openBoard(page, s)
      const first = cardIn(boardColumn(page, s, 'inbox'), s.taskId)
      const second = cardIn(boardColumn(page, s, 'ready'), ready.id)
      await first.click({ modifiers: ['Control'] })
      await expect(first).toHaveClass(/task-row-selected/)
      await second.click({ modifiers: ['Control'] })
      await expect(second).toHaveClass(/task-row-selected/)
      await expect(first).toHaveClass(/task-row-selected/)

      await dropOn(page, first, boardColumn(page, s, 'doing'))
      await expect.poll(async () => (await cardIds(boardColumn(page, s, 'doing'))).sort()).toEqual([s.taskId, ready.id].sort())
    })

    test('a tap opens the card\'s details (ADEV-1477)', async ({ page, request }) => {
      const s = await seedBoard(request, layout)
      await openBoard(page, s)
      await cardIn(boardColumn(page, s, 'inbox'), s.taskId).getByText(s.taskTitle).click()
      await expect(detail(page)).toContainText(s.taskTitle)
    })
  })
}
