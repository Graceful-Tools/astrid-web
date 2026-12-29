import { test, expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { gotoWithRetry } from './utils/test-helpers'
import { settled } from './utils/settled'

/**
 * ADEV-893: the sidebar's icons, names, headings and right-hand controls line up
 * at every layout — mobile (1 column), tablet (2) and desktop (3) — and a list
 * row never carries a settings gear (the footer gear is the only one).
 */

const VIEWPORTS = {
  mobile: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  ipadAir: { width: 1024, height: 768 },
  desktop: { width: 1440, height: 900 },
}

async function openSidebar(page: Page, viewport: { width: number; height: number }): Promise<Locator> {
  await page.setViewportSize(viewport)
  await gotoWithRetry(page, '/')
  if (viewport.width < 1100) {
    await page.locator('[data-hamburger-button]').click()
    const drawer = page.locator('.app-sidebar-mobile.app-sidebar-mobile-open')
    await expect(drawer).toBeVisible()
    // The drawer slides in; measure only once it has settled at the screen edge.
    await expect.poll(async () => (await drawer.boundingBox())?.x ?? -999).toBeGreaterThanOrEqual(-0.5)
    await settled(drawer, 'the drawer')
    return drawer
  }
  const sidebar = page.locator('.app-sidebar')
  await expect(sidebar).toBeVisible()
  return sidebar
}

// Waits for a box: a row can re-render between isVisible() and boundingBox(), which returns null.
const edge = async (locator: Locator, side: 'left' | 'right') => {
  let box = await locator.boundingBox()
  await expect.poll(async () => (box = await locator.boundingBox()) !== null).toBe(true)
  return side === 'left' ? box!.x : box!.x + box!.width
}

/**
 * The same edge of every one that shows, read in one go. Row by row, a list added or removed by
 * another session moves the rows between reads, and an account with many lists runs out the clock.
 */
const edges = (all: Locator, side: 'left' | 'right') =>
  all.evaluateAll((elements, which) => elements
    .filter(element => element.checkVisibility({ visibilityProperty: true }))
    .map(element => element.getBoundingClientRect())
    .filter(box => box.width > 0 && box.height > 0)
    .map(box => box[which]), side)

test.describe('Sidebar alignment (ADEV-893)', () => {
  for (const [name, viewport] of Object.entries(VIEWPORTS)) {
    test(`${name} (${viewport.width}px): icon columns share a left edge, counts a right edge, and rows have no gear`, async ({ page }) => {
      const sidebar = await openSidebar(page, viewport)
      await expect(sidebar.getByTestId('my-tasks-dot')).toBeVisible()

      // Left: every icon column starts at the same x, as does the logo.
      const columns = sidebar.getByTestId('sidebar-icon-column')
      const lefts = await edges(columns, 'left')
      expect(lefts.length).toBeGreaterThanOrEqual(1) // My Tasks; Search (ADEV-907) and Add list (ADEV-908) left the icon column
      const logo = sidebar.locator('img[alt]').first()
      lefts.push(await edge(logo, 'left'))
      for (const x of lefts) expect(Math.abs(x - lefts[0])).toBeLessThanOrEqual(1)

      // Right: every count slot ends at the same x.
      const pills = sidebar.locator('.board-header-badge')
      const rights = await edges(pills, 'right')
      expect(rights.length).toBeGreaterThan(0)
      for (const x of rights) expect(Math.abs(x - rights[0])).toBeLessThanOrEqual(1)

      // No gear on a list row: the footer's is the only one in the sidebar.
      await expect(sidebar.getByRole('button', { name: /^Settings for / })).toHaveCount(0)
      await expect(sidebar.getByTestId('sidebar-gear')).toHaveCount(1)
      const gear = sidebar.getByTestId('sidebar-gear')
      const footerRight = await edge(gear, 'right')
      expect(footerRight).toBeLessThanOrEqual((await sidebar.boundingBox())!.x + (await sidebar.boundingBox())!.width)
    })
  }
})
