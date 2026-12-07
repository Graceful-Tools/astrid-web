/** ADEV-660 — the report reads only its window, not the whole table history. */
import { describe, it, expect, vi } from 'vitest'

const findMany = vi.fn(async (_args: unknown) => [])
vi.mock('@/lib/prisma', () => ({
  prisma: {
    legacyApiDailyUsage: {
      findMany: (args: unknown) => findMany(args),
      findFirst: vi.fn(async () => null),
    },
  },
}))

import { getLegacyUsageReport } from '@/lib/legacy-api-usage-service'

describe('getLegacyUsageReport (ADEV-660)', () => {
  it('bounds the row query to the window', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-07T00:00:00Z'))
    const now = new Date()
    const report = await getLegacyUsageReport({ now, windowDays: 28 })
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { day: { gte: report.windowStart } } }),
    )
    vi.useRealTimers()
  })
})
