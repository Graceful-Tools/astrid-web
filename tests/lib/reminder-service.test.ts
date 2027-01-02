import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ReminderService } from '@/lib/reminder-service'
import { fakeReminderRun, reminderWrites } from '@/tests/helpers/fake-reminder-run'
import { prisma8 } from '@/tests/helpers/fake-prisma8'
import { mockPrisma as appPrisma } from '../setup'
import { listsRunBy } from '../utils/lists-run-by'
import { digestSettings, fakeDigestRows, type FakeTask } from '../utils/fake-digest-rows'

// Mock email service
const mockEmailService = {
  sendTaskReminder: vi.fn(),
  sendDailyDigest: vi.fn(),
  sendWeeklyDigest: vi.fn(),
}

// Mock push notification service
const mockPushService = {
  sendNotification: vi.fn(),
}

/** A due reminder, shaped as the job's query returns it: the user's email, name and language only. */
function due(scheduledFor: string, task: Record<string, unknown>) {
  return {
    id: 'reminder1',
    taskId: 'task1',
    userId: 'user1',
    scheduledFor: new Date(scheduledFor),
    type: 'due_reminder',
    status: 'pending',
    task: { id: 'task1', reminderSent: false, assigneeId: 'user1', creatorId: 'user1', lists: [], ...task },
    user: { email: 'user@example.com', name: 'Test User' },
  }
}

describe('ReminderService', () => {
  let reminderService: ReminderService

  beforeEach(() => {
    vi.clearAllMocks()
    // They can open the lists their tasks are on (ADEV-1623).
    appPrisma.taskList.findMany.mockImplementation(listsRunBy('user1') as never)
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2024-01-15T10:00:00Z')) // Monday 10:00 AM UTC
    reminderService = new ReminderService(mockEmailService, mockPushService)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('Due Reminders', () => {
    it('should send reminder at correct time based on user timezone', async () => {
      const dueDateTime = new Date('2024-01-15T16:00:00Z') // 4 PM UTC = 11 AM EST
      fakeReminderRun(
        [due('2024-01-15T15:00:00Z', { title: 'Important Task', dueDateTime, reminderType: 'both', lists: [{ id: 'list1', name: 'Work' }] })],
        digestSettings('user1', { dailyDigestTimezone: 'America/New_York' }),
      )
      vi.setSystemTime(new Date('2024-01-15T15:00:00Z'))

      await reminderService.processDueReminders()

      // Should send both push and email
      expect(mockPushService.sendNotification).toHaveBeenCalledWith(
        'user1',
        expect.objectContaining({
          title: 'Task Due Soon',
          body: 'Important Task is due at 11:00 AM',
          data: expect.objectContaining({
            taskId: 'task1',
            action: 'task_reminder',
          }),
        })
      )

      expect(mockEmailService.sendTaskReminder).toHaveBeenCalledWith({
        taskId: 'task1',
        title: 'Important Task',
        dueDateTime,
        assigneeEmail: 'user@example.com',
        assigneeName: 'Test User',
        listNames: ['Work'],
        listId: 'list1',
        shortcode: undefined,
        collaborators: [],
        // No stored language: the email stays English (AWTD-1592).
        locale: null,
      })
    })

    it('AWTD-1475: excludes the assignee from the email collaborators query', async () => {
      fakeReminderRun(
        [due('2024-01-15T15:00:00Z', { title: 'Important Task', dueDateTime: new Date('2024-01-15T16:00:00Z'), reminderType: 'email', lists: [{ id: 'list1', name: 'Work' }] })],
        digestSettings('user1', { enablePushReminders: false }),
      )
      vi.setSystemTime(new Date('2024-01-15T15:00:00Z'))

      await reminderService.processDueReminders()

      expect(prisma8.calls('ListMember.all').map(({ where }) => where)).toEqual([
        [{ listId: { in: ['list1'] } }, { userId: { neq: 'user1' } }],
      ])
    })

    it('should respect quiet hours and reschedule reminder', async () => {
      fakeReminderRun(
        [due('2024-01-16T00:00:00Z', { title: 'Late Night Task', dueDateTime: new Date('2024-01-16T01:00:00Z'), reminderType: 'push' })],
        digestSettings('user1', { quietHoursStart: '22:00', quietHoursEnd: '08:00' }),
      )
      // Set current time to the reminder time (during quiet hours)
      vi.setSystemTime(new Date('2024-01-16T00:00:00Z'))

      await reminderService.processDueReminders()

      // Should not send notification during quiet hours
      expect(mockPushService.sendNotification).not.toHaveBeenCalled()

      // Should reschedule reminder to end of quiet hours (8 AM), and release
      // the claim taken before sending — it was postponed, not delivered, so
      // it must be pending again for the run that covers its new time
      // (task 134bf288).
      expect(reminderWrites()).toEqual([
        ['reminder1', { scheduledFor: new Date('2024-01-16T08:00:00Z'), retryCount: 1, status: 'pending' }],
      ])
    })

    it('should handle timezone conversion correctly for different user timezones', async () => {
      fakeReminderRun(
        [due('2024-01-15T05:30:00Z', { title: 'Tokyo Meeting', dueDateTime: new Date('2024-01-15T06:00:00Z'), reminderType: 'both' })],
        digestSettings('user1', { dailyDigestTimezone: 'Asia/Tokyo' }),
      )
      vi.setSystemTime(new Date('2024-01-15T05:30:00Z'))

      await reminderService.processDueReminders()

      expect(mockPushService.sendNotification).toHaveBeenCalledWith(
        'user1',
        expect.objectContaining({
          title: 'Task Due Soon',
          body: 'Tokyo Meeting is due at 3:00 PM', // Should show JST time
        })
      )
    })
  })

  // The digest passes read ReminderSettings by their next-due slot (AWTD-1454), so they run
  // against stateful rows rather than the canned answers above.
  function digestRows(settings: Record<string, unknown>, tasks: FakeTask[]) {
    fakeDigestRows(
      [{ id: 'user1', email: 'user@example.com', name: 'Test User', settings: digestSettings('user1', settings) }],
      tasks
    )
  }

  describe('Daily Digest', () => {
    it('should send daily digest at user specified time in their timezone', async () => {
      const task = (id: string, title: string, dueDateTime: string, list: string): FakeTask => ({
        id, title, dueDateTime: new Date(dueDateTime), isAllDay: false, assigneeId: 'user1', completed: false, lists: [{ name: list }],
      })
      // 9 AM PST is 17:00 UTC during standard time; schedule from just before it.
      vi.setSystemTime(new Date('2024-01-15T16:59:00Z'))
      digestRows({ dailyDigestTime: '09:00', dailyDigestTimezone: 'America/Los_Angeles' }, [
        task('task1', 'Morning Task', '2024-01-15T17:00:00Z', 'Work'), // Today
        task('task2', 'Tomorrow Task', '2024-01-16T17:00:00Z', 'Personal'), // Tomorrow
        task('task3', 'Overdue Task', '2024-01-14T17:00:00Z', 'Important'), // Yesterday
      ])
      await reminderService.processDailyDigests() // schedules the slot

      vi.setSystemTime(new Date('2024-01-15T17:00:00Z'))
      await reminderService.processDailyDigests()

      expect(mockEmailService.sendDailyDigest).toHaveBeenCalledWith({
        userId: 'user1',
        userEmail: 'user@example.com',
        userName: 'Test User',
        dueTodayTasks: [expect.objectContaining({ taskId: 'task1', title: 'Morning Task' })],
        dueTomorrowTasks: [expect.objectContaining({ taskId: 'task2', title: 'Tomorrow Task' })],
        overdueTasks: [expect.objectContaining({ taskId: 'task3', title: 'Overdue Task' })],
        upcomingTasks: [],
        // The email formats its dates on the user's calendar (AWTD-1545).
        timeZone: 'America/Los_Angeles',
        // No stored language: English (AWTD-1592).
        locale: null,
      })
    })

    it('should not send digest if user has disabled it', async () => {
      digestRows(
        { enableDailyDigest: false, dailyDigestTime: '09:00', nextDailyDigestAt: new Date('2024-01-15T09:00:00Z') },
        [{ id: 'task1', title: 'Task', dueDateTime: new Date('2024-01-15T12:00:00Z'), isAllDay: false, assigneeId: 'user1', completed: false, lists: [] }]
      )
      vi.setSystemTime(new Date('2024-01-15T09:00:00Z'))

      await reminderService.processDailyDigests()

      expect(mockEmailService.sendDailyDigest).not.toHaveBeenCalled()
    })
  })

  describe('Weekly Digest', () => {
    it('should send weekly digest with upcoming tasks due this week', async () => {
      const task = (id: string, title: string, dueDateTime: string, list: string): FakeTask => ({
        id, title, dueDateTime: new Date(dueDateTime), isAllDay: false, assigneeId: 'user1', completed: false, lists: [{ name: list }],
      })
      // Monday (start of week) at digest time.
      digestRows(
        { dailyDigestTime: '09:00', dailyDigestTimezone: 'UTC', nextWeeklyDigestAt: new Date('2024-01-15T09:00:00Z') },
        [
          task('task1', 'Wednesday Task', '2024-01-17T12:00:00Z', 'Work'), // This Wednesday
          task('task2', 'Friday Task', '2024-01-19T15:00:00Z', 'Projects'), // This Friday
        ]
      )
      vi.setSystemTime(new Date('2024-01-15T09:00:00Z'))

      await reminderService.processWeeklyDigests()

      expect(mockEmailService.sendWeeklyDigest).toHaveBeenCalledWith({
        userId: 'user1',
        userEmail: 'user@example.com',
        userName: 'Test User',
        upcomingTasks: [
          expect.objectContaining({ taskId: 'task1', title: 'Wednesday Task' }),
          expect.objectContaining({ taskId: 'task2', title: 'Friday Task' }),
        ],
        timeZone: 'UTC',
        locale: null,
      })
    })

    it('AWTD-1545: tells the email which tasks are all-day, and in which zone', async () => {
      // An all-day date is UTC midnight of its day: without isAllDay the email would show a
      // Los Angeles user the previous evening at 4:00 PM.
      digestRows(
        { dailyDigestTime: '09:00', dailyDigestTimezone: 'America/Los_Angeles', nextWeeklyDigestAt: new Date('2024-01-15T17:00:00Z') },
        [
          { id: 'allday', title: 'All-day Wednesday', dueDateTime: new Date('2024-01-17T00:00:00Z'), isAllDay: true, assigneeId: 'user1', completed: false, lists: [] },
          { id: 'timed', title: 'Timed Friday', dueDateTime: new Date('2024-01-19T18:00:00Z'), isAllDay: false, assigneeId: 'user1', completed: false, lists: [] },
        ]
      )
      vi.setSystemTime(new Date('2024-01-15T17:00:00Z')) // Monday 09:00 in Los Angeles

      await reminderService.processWeeklyDigests()

      expect(mockEmailService.sendWeeklyDigest).toHaveBeenCalledWith(expect.objectContaining({
        timeZone: 'America/Los_Angeles',
        upcomingTasks: [
          expect.objectContaining({ taskId: 'allday', isAllDay: true }),
          expect.objectContaining({ taskId: 'timed', isAllDay: false }),
        ],
      }))
    })
  })

  describe('Reminder Validation', () => {
    it('should not send reminders too far in advance', async () => {
      // Due 10 days from now (too far).
      fakeReminderRun([due('2024-01-15T08:00:00Z', { title: 'Future Task', dueDateTime: new Date('2024-01-25T18:00:00Z'), reminderType: 'email' })])
      vi.setSystemTime(new Date('2024-01-15T08:00:00Z'))

      await reminderService.processDueReminders()

      // Should not send reminder more than 7 days in advance
      expect(mockEmailService.sendTaskReminder).not.toHaveBeenCalled()

      // Should reschedule the reminder, and release the claim taken before
      // sending: postponed is not delivered, so it goes back to pending for
      // the run that covers its new time (task 134bf288).
      expect(reminderWrites()).toEqual([
        ['reminder1', { scheduledFor: new Date('2024-01-18T18:00:00.000Z'), status: 'pending' }], // 7 days before due date
      ])
    })

    it('should handle past due tasks appropriately', async () => {
      fakeReminderRun(
        [due('2024-01-14T11:00:00Z', { title: 'Overdue Task', dueDateTime: new Date('2024-01-14T12:00:00Z'), reminderType: 'both' })],
        digestSettings('user1'),
      )

      await reminderService.processDueReminders()

      // Should send overdue notification with appropriate message
      expect(mockPushService.sendNotification).toHaveBeenCalledWith(
        'user1',
        expect.objectContaining({
          title: 'Task Overdue',
          body: expect.stringContaining('Overdue Task is overdue'),
        })
      )
    })
  })

  describe('Error Handling', () => {
    it('should handle email sending failures gracefully', async () => {
      fakeReminderRun(
        [due('2024-01-15T15:00:00Z', { title: 'Test Task', dueDateTime: new Date('2024-01-15T16:00:00Z'), reminderType: 'email', lists: [{ id: 'list1', name: 'Work' }] })],
        digestSettings('user1', { enablePushReminders: false }),
      )
      mockEmailService.sendTaskReminder.mockRejectedValueOnce(new Error('Email service unavailable'))
      vi.setSystemTime(new Date('2024-01-15T15:00:00Z'))

      await reminderService.processDueReminders()

      // Should mark reminder as failed and increment retry count
      expect(reminderWrites()).toEqual([
        ['reminder1', {
          status: 'failed',
          retryCount: 1,
          data: { lastError: 'Email service unavailable', lastAttempt: '2024-01-15T15:00:00.000Z' },
        }],
      ])
    })

    it('should retry failed reminders with exponential backoff', async () => {
      fakeReminderRun([{ id: 'reminder1', retryCount: 2 }])

      const result = await reminderService.retryFailedReminders()

      // Should reschedule with exponential backoff (4 minutes for retry 2: 2^2 = 4)
      expect(reminderWrites()).toEqual([
        ['reminder1', { scheduledFor: new Date('2024-01-15T10:04:00Z'), status: 'pending' }],
      ])
      expect(result).toEqual({ eligible: 1, rescheduled: 1, failed: 0 })
    })

    it('ADEV-1768: a reminder deleted before its retry is neither rescheduled nor a failure', async () => {
      fakeReminderRun([{ id: 'reminder1', retryCount: 0 }])
      prisma8.answer('ReminderQueue.updateFirst', null)

      expect(await reminderService.retryFailedReminders()).toEqual({ eligible: 1, rescheduled: 0, failed: 0 })
    })
  })
})
