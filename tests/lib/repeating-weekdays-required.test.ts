import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: { task: { findUnique: vi.fn(), update: vi.fn() } },
}))

import { validateRepeatingData } from '@/lib/task-enums'
import { handleRepeatingTaskCompletion } from '@/lib/repeating-task-handler'
import { setRepeatingCore, RolloverUnavailableError } from '@/lib/repeating-rollover'
import { prisma } from '@/lib/prisma'

const findUnique = (prisma as unknown as { task: { findUnique: Mock } }).task.findUnique

const everyTwoWeeks = { type: 'custom', unit: 'weeks', interval: 2, endCondition: 'never' }

describe('ADEV-667: a custom weekly repeat needs weekdays', () => {
  it('refuses a weeks pattern with no weekdays, naming the field', () => {
    for (const bad of [everyTwoWeeks, { ...everyTwoWeeks, weekdays: [] }, JSON.stringify(everyTwoWeeks)]) {
      const result = validateRepeatingData('custom', bad)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toContain('weekdays')
    }
  })

  it('accepts a weeks pattern with weekdays, other units, and non-custom schedules', () => {
    expect(validateRepeatingData('custom', { ...everyTwoWeeks, weekdays: ['tuesday'] }).ok).toBe(true)
    expect(validateRepeatingData('custom', { type: 'custom', unit: 'days', interval: 2, endCondition: 'never' }).ok).toBe(true)
    expect(validateRepeatingData('weekly', everyTwoWeeks).ok).toBe(true)
    expect(validateRepeatingData('custom', undefined).ok).toBe(true)
  })
})

describe('ADEV-667: completion never ends a series whose endCondition is never', () => {
  beforeEach(() => vi.clearAllMocks())

  it('refuses the completion (retryable) instead of clearing the repeat', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-07T00:00:00.000Z'))
    setRepeatingCore(() => ({ nextDueDate: null, shouldTerminate: true, newOccurrenceCount: 1 }))
    try {
      findUnique.mockResolvedValue({
        repeating: 'custom',
        repeatingData: everyTwoWeeks,
        repeatFrom: 'COMPLETION_DATE',
        occurrenceCount: 0,
        dueDateTime: new Date('2026-12-01T15:00:00.000Z'),
        isAllDay: false,
      })
      await expect(handleRepeatingTaskCompletion('t', false, true)).rejects.toBeInstanceOf(RolloverUnavailableError)
    } finally {
      setRepeatingCore(null)
      vi.useRealTimers()
    }
  })
})
