/**
 * What the reminders job finds in the database, for a unit test of `ReminderService` (ADEV-1768):
 * these rows are due, nobody else has claimed them, and the lists have no other people on them.
 * Whether the queries find the right rows is for
 * tests/integration/postgres/reminders-on-prisma8-adev-1768.test.ts.
 */
import { prisma8, type FakeCall } from '@/tests/helpers/fake-prisma8'

/** A claim names one reminder; the job's other bulk writes sweep by age, and here find nothing. */
const isClaim = (call: FakeCall) => call.where.some(condition => 'id' in (condition as object))

export function fakeReminderRun(due: unknown[], settings: object | null = null) {
  prisma8.reset()
  prisma8.answer('ReminderQueue.all', due)
  prisma8.answer('ReminderQueue.updateAndCount', (call: FakeCall) => (isClaim(call) ? 1 : 0))
  prisma8.answer('ReminderQueue.updateFirst', {})
  prisma8.answer('ReminderSettings.first', settings)
  prisma8.answer('Task.updateFirst', {})
  prisma8.answer('Shortcode.first', null)
  prisma8.answer('ListMember.all', [])
  prisma8.answer('User.all', [])
}

/** The writes to single reminders so far, as `[id, what was written]`. */
export const reminderWrites = () =>
  prisma8.calls('ReminderQueue.updateFirst').map(({ where, args }) => [(where[0] as { id: string }).id, args[0]])
