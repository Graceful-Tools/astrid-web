/**
 * RED for task 134bf288.
 *
 * processDueReminders fetched EVERY due reminder with a deep include and
 * processed them one at a time, marking each 'sent' only AFTER the email and
 * push had gone out. After any outage the backlog exceeds the function's time
 * limit, the invocation is killed part-way through, and every reminder already
 * delivered is still 'pending' — so the next minute re-sends them, and the
 * minute after that. This matters right now because the cron has not run since
 * 2026-08-19, so the first successful run meets a multi-week backlog.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ReminderService } from '@/lib/reminder-service'
import { fakeReminderRun } from '@/tests/helpers/fake-reminder-run'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

const emailService = { sendTaskReminder: vi.fn() }
const pushService = { sendNotification: vi.fn() }
const service = new ReminderService(emailService as never, pushService as never)

function reminder(id: string) {
  return {
    id,
    userId: 'u1',
    taskId: 't1',
    retryCount: 0,
    data: {},
    task: { id: 't1', dueDateTime: null as Date | null, reminderType: 'both', lists: [] },
    user: { email: 'u@e.test', name: 'U' },
  }
}

/** The bulk writes that set this status. */
const sweepsTo = (status: string) =>
  prisma8.calls('ReminderQueue.updateAndCount').filter(({ args }) => (args[0] as { status: string }).status === status)

beforeEach(() => {
  vi.clearAllMocks()
  fakeReminderRun([])
})

describe('processDueReminders', () => {
  it('bounds the batch instead of loading the whole backlog', async () => {
    await service.processDueReminders()

    const [query] = prisma8.calls('ReminderQueue.all')
    expect(query.limit).toBeGreaterThan(0)
    expect(query.orderBy).toEqual([{ scheduledFor: { asc: true } }])
  })

  it('claims a reminder before sending, conditionally on it still being pending', async () => {
    fakeReminderRun([reminder('r1')])
    let claimedBeforeSending = false
    emailService.sendTaskReminder.mockImplementationOnce(async () => { claimedBeforeSending = sweepsTo('sending').length === 1 })

    await service.processDueReminders()

    expect(sweepsTo('sending').map(({ where }) => where)).toEqual([[{ id: 'r1', status: 'pending' }]])
    expect(claimedBeforeSending).toBe(true)
  })

  it('skips a reminder another run already claimed', async () => {
    fakeReminderRun([reminder('r1')])
    prisma8.answer('ReminderQueue.updateAndCount', 0) // lost the race

    await service.processDueReminders()

    // No delivery, and no settings lookup — it never entered processing.
    expect(prisma8.calls('ReminderSettings.first')).toEqual([])
    expect(emailService.sendTaskReminder).not.toHaveBeenCalled()
  })

  it('returns reminders stuck mid-delivery to the queue', async () => {
    await service.processDueReminders()

    expect(sweepsTo('pending').map(({ where }) => where)).toEqual([
      [{ status: 'sending' }, { updatedAt: { lt: expect.any(Date) } }],
    ])
  })
})

/**
 * RED for AWTD-1448. A user with no ReminderSettings row (69 of 133 in prod)
 * had every due reminder released back to pending, and the caller still
 * counted it as sent — the cron logged remindersSent:4 every minute for a year.
 */
describe('AWTD-1448: users without a ReminderSettings row', () => {
  it('delivers using the schema defaults instead of skipping, and counts it sent', async () => {
    fakeReminderRun([reminder('r1')])

    const result = await service.processDueReminders()

    expect(emailService.sendTaskReminder).toHaveBeenCalled()
    expect(pushService.sendNotification).toHaveBeenCalled()
    expect(result.sent).toBe(1)
    expect(result.deferred).toBe(0)
  })

  it('does not count a released (rescheduled) reminder as sent', async () => {
    const r = reminder('r1')
    r.task.dueDateTime = new Date(Date.now() + 30 * 24 * 3600 * 1000)
    fakeReminderRun([r])

    const result = await service.processDueReminders()

    expect(result.sent).toBe(0)
    expect(result.deferred).toBe(1)
  })

  it('expires reminders overdue by more than a week instead of delivering them late', async () => {
    await service.processDueReminders()

    expect(sweepsTo('expired').map(({ where }) => where)).toEqual([
      [{ status: 'pending', type: 'due_reminder' }, { scheduledFor: { lt: expect.any(Date) } }],
    ])
  })
})
