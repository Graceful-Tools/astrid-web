/** A named list's saved filters, on the list and on its board, on a desktop, an iPad and a phone (ADEV-1565). */
import { test, expect } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { addMember, PROJECT_MEMBER_EMAIL, seedTask } from './utils/v1-seed'
import { gear, isBoard, open, seed, wholeBoard } from './utils/surface-fixtures'

/** Each filter: its row, the choice, and how to seed one task it keeps and one more it hides. */
const FILTERS = [
  {
    name: 'Repeating: Daily (ADEV-1565)',
    shot: 'daily-only',
    row: 'repeating-filter-row',
    option: /^daily$/i,
    seedTasks: async (request: APIRequestContext, listId: string) => ({
      kept: await seedTask(request, [listId], `Every day ${Date.now()}`, { repeating: 'daily' }),
      hidden: await seedTask(request, [listId], `Once ${Date.now()}`),
    }),
  },
  {
    name: 'Assignee: Not me (ADEV-1714)',
    shot: 'not-me',
    row: 'assignee-filter-row',
    option: /^not me/i,
    seedTasks: async (request: APIRequestContext, listId: string) => {
      const member = await addMember(request, listId, PROJECT_MEMBER_EMAIL)
      const session = await (await request.get('/api/auth/session')).json()
      return {
        kept: await seedTask(request, [listId], `Theirs ${Date.now()}`, { assigneeId: member.id }),
        hidden: await seedTask(request, [listId], `Mine ${Date.now()}`, { assigneeId: session.user.id }),
      }
    },
  },
]

for (const surface of ['list', 'list-board'] as const) {
  for (const filter of FILTERS) {
    test(`a ${surface} set to ${filter.name} keeps only those tasks, and still does after a reload`, async ({ page, request }, testInfo) => {
      const s = await seed(request, surface)
      const { kept, hidden } = await filter.seedTasks(request, s.listId)
      await open(page, s)
      const area = isBoard(surface) ? wholeBoard(page, s) : page.locator('body')
      // One phone column at a time, so this asks which tasks are drawn, not which are on screen.
      const row = (taskId: string) => area.locator(`[data-task-id="${taskId}"]`)
      await expect(row(hidden.id)).toHaveCount(1)
      await expect(row(kept.id)).toHaveCount(1)

      await gear(page).click()
      const picker = page.getByTestId(filter.row).getByRole('combobox')
      await picker.scrollIntoViewIfNeeded()
      const saved = page.waitForResponse(response => response.url().includes(`/lists/${s.listId}`) && response.request().method() !== 'GET')
      await picker.click()
      await page.getByRole('option', { name: filter.option }).click()
      expect((await saved).ok()).toBe(true)
      await expect(page.getByRole('listbox')).toHaveCount(0)
      // The listbox hands focus back a tick after it goes; until then the settings do not hear Escape.
      await expect(picker).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('settings-modal-card')).toHaveCount(0)

      await expect(row(hidden.id)).toHaveCount(0)
      await expect(row(s.taskId)).toHaveCount(0)
      await expect(row(kept.id)).toHaveCount(1)
      await open(page, s)
      await expect(row(kept.id)).toHaveCount(1)
      await expect(row(hidden.id)).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath(`${surface}-${filter.shot}-${testInfo.project.name}.png`), animations: 'disabled' })
    })
  }
}
