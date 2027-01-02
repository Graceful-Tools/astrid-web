/**
 * Task e0613ae5 — first slice of collapsing the duplicated legacy↔v1 routes.
 *
 * `POST /api/reminders/:id/snooze` and `POST /api/v1/reminders/:id/snooze` were
 * two independent implementations of the same ~40 lines: same ownership check,
 * same 5-snooze cap (removed in AWTD-1583), same scheduledFor arithmetic, same `data` merge. They
 * differed only in how the caller is authenticated and whether the response
 * carries a `meta` envelope.
 *
 * A straight re-export cannot fix that pair — it would either add `meta` to the
 * legacy response or strip it from v1, and both shapes are pinned by contract
 * tests (tests/api/legacy-contract.test.ts, tests/api/v1-contract.test.ts).
 * So the rule moves to lib/ and each route keeps its own auth and its own
 * response shape. That is the pattern the other 27 pairs should follow.
 *
 * These tests are on the extracted rule, because that is where the behaviour
 * now lives — and because a rule with no route around it is far easier to
 * pin down than either handler was.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { snoozeReminder } from '@/lib/reminder-snooze'
import { prisma8, type FakeCall } from '@/tests/helpers/fake-prisma8'

interface Written {
  status: string
  retryCount: number
  data: Record<string, unknown>
}
const written = () => prisma8.calls('ReminderQueue.updateFirst').map(({ args }) => args[0] as Written)

const BASE = {
  id: 'rem-1',
  userId: 'owner-1',
  scheduledFor: new Date('2026-08-13T10:00:00.000Z'),
  retryCount: 0,
  data: {} as Record<string, unknown> | null,
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-08-13T09:00:00.000Z'))
  prisma8.reset()
  prisma8.answer('ReminderQueue.first', BASE)
  prisma8.answer('ReminderQueue.updateFirst', ({ args }: FakeCall) => ({ ...BASE, ...(args[0] as object) }))
})

describe('snoozeReminder (task e0613ae5)', () => {
  it('pushes the reminder out by the requested minutes', async () => {
    const result = await snoozeReminder({ reminderId: 'rem-1', userId: 'owner-1', minutes: 15 })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.scheduledFor.toISOString()).toBe('2026-08-13T09:15:00.000Z')
    expect(result.snoozeCount).toBe(1)
  })

  it('refuses a reminder that does not exist', async () => {
    prisma8.answer('ReminderQueue.first', null)

    const result = await snoozeReminder({ reminderId: 'nope', userId: 'owner-1', minutes: 15 })

    expect(result).toMatchObject({ ok: false, status: 404 })
    expect(written()).toEqual([])
  })

  it('ADEV-1768: answers 404 for one removed between the read and the write', async () => {
    prisma8.answer('ReminderQueue.updateFirst', null)

    const result = await snoozeReminder({ reminderId: 'rem-1', userId: 'owner-1', minutes: 15 })

    expect(result).toMatchObject({ ok: false, status: 404 })
  })

  it("refuses someone else's reminder", async () => {
    const result = await snoozeReminder({ reminderId: 'rem-1', userId: 'stranger', minutes: 15 })

    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(written()).toEqual([])
  })

  it('AWTD-1583 (D37): snoozes as often as asked — a sixth snooze is accepted, as on iOS and in the core', async () => {
    prisma8.answer('ReminderQueue.first', { ...BASE, data: { snoozeCount: 5 } })

    const result = await snoozeReminder({ reminderId: 'rem-1', userId: 'owner-1', minutes: 15 })

    expect(result).toMatchObject({ ok: true, snoozeCount: 6 })
    expect(written()).toHaveLength(1)
  })

  it('preserves the ORIGINAL scheduledFor across repeated snoozes', async () => {
    // The subtle one: `originalScheduledFor` must survive, or the second snooze
    // overwrites it with the already-snoozed time and the record of when the
    // reminder was actually due is lost. Both old implementations had this;
    // it is the kind of detail an extraction quietly drops.
    prisma8.answer('ReminderQueue.first', {
      ...BASE,
      scheduledFor: new Date('2026-08-13T09:15:00.000Z'),
      data: { snoozeCount: 1, originalScheduledFor: '2026-08-13T10:00:00.000Z' },
    })

    await snoozeReminder({ reminderId: 'rem-1', userId: 'owner-1', minutes: 30 })

    const [{ data, status, retryCount }] = written()
    expect(data.originalScheduledFor).toBe('2026-08-13T10:00:00.000Z')
    expect(data.snoozeCount).toBe(2)
    expect(status).toBe('pending')
    expect(retryCount).toBe(1)
  })

  it('records the original scheduledFor on the FIRST snooze', async () => {
    await snoozeReminder({ reminderId: 'rem-1', userId: 'owner-1', minutes: 15 })

    expect(written()[0].data.originalScheduledFor).toBe(BASE.scheduledFor.toISOString())
  })
})
