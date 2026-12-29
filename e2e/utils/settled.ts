import { expect } from '@playwright/test'
import type { Locator } from '@playwright/test'

/**
 * Waiting for the page to stop moving, instead of `waitForTimeout` (ADEV-1460). A fixed sleep before
 * a measurement is a guess at how long an animation takes, and a slow runner outlasts it (ADEV-1413).
 * tests/rules/e2e-fixed-waits-ratchet.test.ts counts the sleeps that are left.
 */

/**
 * Waits until an element has stopped moving: no animation or transition is running on it or on
 * anything around it, and its box is the same two frames later. An animation inside it (a spinner)
 * does not move it, so it is not waited for.
 */
export async function settled(target: Locator, what = 'the element') {
  await expect.poll(() => target.evaluate(async element => {
    const box = () => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return [x, y, width, height].join(' ')
    }
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    let moving = 0
    for (let el: Element | null = element; el; el = el.parentElement) {
      // One that ended but holds its last frame (`forwards`) is still listed, and moves nothing.
      moving += el.getAnimations().filter(animation => animation.playState !== 'finished').length
    }
    if (moving) return `${moving} running animation(s)`
    const before = box()
    await frame()
    await frame()
    const after = box()
    return before === after ? 'still' : `moved from ${before} to ${after}`
  }), { message: `${what} is still moving` }).toBe('still')
}

/** Waits until a scroller has come to rest: its position is the same on two consecutive reads. */
export async function scrollSettled(scroller: Locator) {
  let last = ''
  await expect.poll(async () => {
    const previous = last
    last = await scroller.evaluate(async element => {
      // Two frames, so that two reads can never see the same frame of a scroll in progress.
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
      await frame()
      await frame()
      return `${element.scrollLeft} ${element.scrollTop}`
    })
    return last === previous
  }, { message: 'the scroller is still scrolling' }).toBe(true)
}
