/**
 * The header of each centre surface, on a desktop, an iPad and a phone (ADEV-982): its sidebar
 * button, gear, funnel, icons, menu and messages switch. The bugs it would have caught: no sidebar
 * button on a project's header, and a doubled header.
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { row } from './utils/v1-seed'
import { SURFACES } from './utils/surface-matrix'
import { funnel, gear, isProject, open, seed, showView, sidebarToggle } from './utils/surface-fixtures'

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
  })
}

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
})
