/**
 * ADEV-1213: the phone's task details slide in from the frame that draws them, by the stylesheet
 * alone (@starting-style). The panel here is a bare element with the app's classes, so this needs no
 * sign-in: it tests what the browser does with the compiled CSS, which a unit test cannot.
 */
import { expect, test } from '@playwright/test'

import { gotoWithRetry } from './utils/test-helpers'

/** Draw a panel and read where its left edge is on each frame until the slide is over. */
const film = `(async (taskPane) => {
  const panel = document.createElement('div');
  panel.className = 'task-panel-mobile task-panel-mobile-open';
  if (taskPane) panel.setAttribute('data-task-pane', '');
  document.body.append(panel);
  const lefts = [panel.getBoundingClientRect().left / window.innerWidth];
  const slides = panel.getAnimations().length;
  await Promise.all(panel.getAnimations().map((slide) => slide.finished));
  lefts.push(panel.getBoundingClientRect().left / window.innerWidth);
  panel.remove();
  return { lefts, slides };
})`

test('task details start off screen, slide, and end in place (ADEV-1213)', async ({ page }) => {
  await gotoWithRetry(page, '/auth/signin')

  const details = await page.evaluate<{ lefts: number[]; slides: number }>(`${film}(true)`)
  expect(details.slides).toBe(1)
  expect(details.lefts[0]).toBeGreaterThan(0.9)
  expect(details.lefts[1]).toBeCloseTo(0, 2)

  // Settings uses the same class and is simply there.
  const settings = await page.evaluate<{ lefts: number[]; slides: number }>(`${film}(false)`)
  expect(settings.slides).toBe(0)
  expect(settings.lefts[0]).toBeCloseTo(0, 2)
})

test('reduced motion shows task details in place at once (ADEV-1213)', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await gotoWithRetry(page, '/auth/signin')
  const details = await page.evaluate<{ lefts: number[]; slides: number }>(`${film}(true)`)
  expect(details.slides).toBe(0)
  expect(details.lefts[0]).toBeCloseTo(0, 2)
})
