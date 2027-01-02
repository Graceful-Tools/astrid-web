/**
 * Task e0613ae5 — second slice, same pattern as lib/reminder-snooze.ts.
 *
 * `POST /api/reminders/:id/dismiss` and its v1 twin were another pair of
 * independent copies: same ownership check, same dismissAll fan-out, same
 * "mark the task reminderSent when nothing is left pending" rule. As with
 * snooze, they differ only in auth and the `meta` envelope, so the rule moves
 * to lib/ and both routes keep their own formatting.
 *
 * Dismiss has more branching than snooze, and the branch worth pinning hardest
 * is `dismissAll && reminder.taskId`: asking to dismiss all reminders for a
 * reminder that belongs to no task must fall through to dismissing just that
 * one, not delete somebody's whole queue.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { dismissReminder } from '@/lib/reminder-dismiss'
import { prisma8, type FakeCall } from '@/tests/helpers/fake-prisma8'

const REMINDER = { id: 'rem-1', userId: 'owner-1', taskId: 'task-1' as string | null }

/** What is stored: the reminder asked for, and another still pending for its task (or none). */
function stored(reminder: typeof REMINDER | null, stillPending: { id: string } | null = null) {
  prisma8.answer('ReminderQueue.first', (call: FakeCall) => ('id' in (call.where[0] as object) ? reminder : stillPending))
}

const deletedOne = () => prisma8.calls('ReminderQueue.deleteFirst').map(({ where }) => where)
const deletedMany = () => prisma8.calls('ReminderQueue.deleteAndCount').map(({ where }) => where)
const tasksMarked = () => prisma8.calls('Task.updateFirst').map(({ where, args }) => [...where, ...args])

beforeEach(() => {
  prisma8.reset()
  stored(REMINDER)
  prisma8.answer('ReminderQueue.deleteFirst', REMINDER)
  prisma8.answer('ReminderQueue.deleteAndCount', 3)
  prisma8.answer('Task.updateFirst', {})
})

describe('dismissReminder (task e0613ae5)', () => {
  it('refuses a reminder that does not exist', async () => {
    stored(null)

    const result = await dismissReminder({ reminderId: 'nope', userId: 'owner-1', dismissAll: false })

    expect(result).toMatchObject({ ok: false, status: 404 })
    expect([...deletedOne(), ...deletedMany()]).toEqual([])
  })

  it("refuses someone else's reminder", async () => {
    const result = await dismissReminder({ reminderId: 'rem-1', userId: 'stranger', dismissAll: false })

    expect(result).toMatchObject({ ok: false, status: 403 })
    expect([...deletedOne(), ...deletedMany()]).toEqual([])
  })

  it('dismisses just the one, and marks the task when nothing is left pending', async () => {
    const result = await dismissReminder({ reminderId: 'rem-1', userId: 'owner-1', dismissAll: false })

    expect(result).toMatchObject({ ok: true, dismissedCount: 1 })
    expect(deletedOne()).toEqual([[{ id: 'rem-1' }]])
    expect(tasksMarked()).toEqual([[{ id: 'task-1' }, { reminderSent: true }]])
  })

  it('leaves the task alone when other reminders are still pending', async () => {
    stored(REMINDER, { id: 'rem-2' })

    const result = await dismissReminder({ reminderId: 'rem-1', userId: 'owner-1', dismissAll: false })

    expect(result).toMatchObject({ ok: true, dismissedCount: 1 })
    expect(tasksMarked()).toEqual([])
  })

  it('ADEV-1768: one that somebody else removed in between is dismissed all the same', async () => {
    prisma8.answer('ReminderQueue.deleteFirst', null)

    const result = await dismissReminder({ reminderId: 'rem-1', userId: 'owner-1', dismissAll: false })

    expect(result).toMatchObject({ ok: true, dismissedCount: 1 })
  })

  it('dismissAll clears every pending reminder for the task and counts them', async () => {
    const result = await dismissReminder({ reminderId: 'rem-1', userId: 'owner-1', dismissAll: true })

    expect(result).toMatchObject({ ok: true, dismissedCount: 3 })
    expect(deletedMany()).toEqual([[{ taskId: 'task-1', userId: 'owner-1', status: 'pending' }]])
    expect(tasksMarked()).toEqual([[{ id: 'task-1' }, { reminderSent: true }]])
  })

  it('dismissAll on a reminder with NO task dismisses only that reminder', async () => {
    // The edge the original `dismissAll && reminder.taskId` guard exists for.
    // Without it, a task-less reminder would take the fan-out path with
    // taskId: null and could match far more rows than the caller asked for.
    stored({ ...REMINDER, taskId: null })

    const result = await dismissReminder({ reminderId: 'rem-1', userId: 'owner-1', dismissAll: true })

    expect(result).toMatchObject({ ok: true, dismissedCount: 1 })
    expect(deletedMany()).toEqual([])
    expect(deletedOne()).toEqual([[{ id: 'rem-1' }]])
    expect(tasksMarked()).toEqual([])
  })
})
