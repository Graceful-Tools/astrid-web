import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'

/**
 * ADEV-1148 — the due date picker offers the app's choices, in the app's order.
 * Source-pin ratchet, like the other tests in this folder.
 */
const source = fs.readFileSync(
  path.join(process.cwd(), 'components/task-detail/TaskFieldEditors.tsx'),
  'utf8',
)

describe('due date picker parity (ADEV-1148)', () => {
  it('offers "In 3 days"', () => {
    expect(source).toContain("'time.inThreeDays'")
  })

  it('uses the shared "Next week" wording, not the detail-only "Next Week"', () => {
    expect(source).not.toContain("t('tasks.detail.nextWeek')")
    expect(source).toContain("'time.nextWeek'")
  })

  it('puts "No due date" before the quick choices', () => {
    const clear = source.indexOf("t('tasks.noDueDate')")
    expect(clear).toBeGreaterThan(-1)
    expect(clear).toBeLessThan(source.indexOf("'time.today'"))
  })

  it('keeps the popover off the screen edge', () => {
    expect(source).toMatch(/collisionPadding=\{\d+\}/)
  })
})
