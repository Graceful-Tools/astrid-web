/**
 * Tasks a list's sort cannot tell apart are drawn newest first, as core orders them on every client
 * (ADEV-1566). The list view skipped core, so ties fell in whatever order the tasks arrived in.
 */
import { test, expect } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { freshList, row, seedTask } from './utils/v1-seed'

test('a list sorted by priority draws tied tasks newest first (ADEV-1566)', async ({ page, request }, testInfo) => {
  const list = await freshList(request, 'Tied order')
  const saved = await request.put(`/api/v1/lists/${list.id}`, { data: { sortBy: 'priority' } })
  expect(saved.ok(), await saved.text()).toBeTruthy()

  const stamp = Date.now()
  const titles = ['First', 'Second', 'Third'].map((name) => `${name} made ${stamp}`)
  const ids: string[] = []
  for (const title of titles) ids.push((await seedTask(request, [list.id], title, { priority: 2 })).id)
  // Editing one must not move it: the order is by when a task was made.
  const edited = await request.put(`/api/v1/tasks/${ids[1]}`, { data: { description: 'Edited last' } })
  expect(edited.ok(), await edited.text()).toBeTruthy()

  await gotoWithRetry(page, `/lists/${list.id}`)
  for (const title of titles) await expect(row(page, title).first()).toBeVisible()
  const drawn = async () => {
    const tops = await Promise.all(titles.map(async (title) => ({ title, y: (await row(page, title).first().boundingBox())?.y ?? 0 })))
    return tops.sort((a, b) => a.y - b.y).map(({ title }) => title)
  }
  await page.screenshot({ path: testInfo.outputPath('tied-order.png') })
  await expect.poll(drawn).toEqual([...titles].reverse())
})
