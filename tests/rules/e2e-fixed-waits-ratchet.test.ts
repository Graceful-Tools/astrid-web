/**
 * RATCHET — ADEV-1460 (from the AWTD-1327 test audit).
 *
 * `waitForTimeout` in a browser test guesses how long something takes. On a slow
 * runner the guess is wrong and the test measures a panel mid-slide (ADEV-1291,
 * ADEV-1413); on a fast one it wastes the difference. e2e/README.md already said
 * not to use it, and the count still rose from 12 to 20 in a week.
 *
 * Two failures, opposite meanings:
 *   - more than the budget → wait for the thing itself: `settled(locator)` for an
 *     animation, `scrollSettled(locator)` for a scroll (both e2e/utils/settled.ts),
 *     `expect.poll` for anything else. Do not raise the number.
 *   - fewer than the budget → good. Lower FIXED_WAIT_BUDGET to lock it in.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const E2E = join(process.cwd(), 'e2e')

/**
 * The 8 left on 2026-12-29 do not wait for an animation: three retry pauses in
 * global-setup, one inside a poll, and four that check nothing MORE happens.
 */
const FIXED_WAIT_BUDGET = 8

function findFixedWaits(): string[] {
  return readdirSync(E2E, { recursive: true, encoding: 'utf8' })
    .map((file) => file.split('\\').join('/'))
    .filter((file) => file.endsWith('.ts'))
    .sort()
    .flatMap((file) =>
      readFileSync(join(E2E, file), 'utf8')
        .split('\n')
        .flatMap((line, i) => (/\.waitForTimeout\(/.test(line) ? [`e2e/${file}:${i + 1}`] : [])),
    )
}

describe('fixed waits in the browser tests only fall (ADEV-1460)', () => {
  it('has no more fixed waits than the budget', () => {
    const waits = findFixedWaits()
    expect(
      waits.length,
      `wait for the thing itself with settled() or scrollSettled() from e2e/utils/settled.ts, not waitForTimeout:\n${waits.join('\n')}`,
    ).toBeLessThanOrEqual(FIXED_WAIT_BUDGET)
  })

  it('has a budget that is not stale', () => {
    const waits = findFixedWaits()
    expect(waits.length, `lower FIXED_WAIT_BUDGET to ${waits.length}`).toBeGreaterThanOrEqual(FIXED_WAIT_BUDGET)
  })
})
