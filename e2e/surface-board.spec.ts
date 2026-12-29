/**
 * How a board is laid out, on a desktop, an iPad and a phone (ADEV-982): when a list opens on it,
 * its column headers, and a project's board matching each list's own.
 */
import { test, expect } from '@playwright/test'
import { freshList, row } from './utils/v1-seed'
import { gotoWithRetry } from './utils/test-helpers'
import { open, seed } from './utils/surface-fixtures'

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
