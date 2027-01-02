import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { POST as snoozeHandler } from '@/app/api/v1/reminders/[id]/snooze/route'
import { POST as dismissHandler } from '@/app/api/v1/reminders/[id]/dismiss/route'
import { GET as statusHandler } from '@/app/api/reminders/status/route'

// Mock dependencies
vi.mock('next-auth', () => ({
  getServerSession: vi.fn(),
}))

vi.mock('@/lib/auth-config', () => ({
  authConfig: {},
}))

// Snooze and dismiss are v1 and authenticate through authenticateAPI;
// /api/reminders/status still reads the session.
vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {
    constructor(msg = 'Unauthorized') { super(msg); this.name = 'UnauthorizedError' }
  }
  class ForbiddenError extends Error {
    constructor(msg = 'Forbidden') { super(msg); this.name = 'ForbiddenError' }
  }
  return {
    authenticateAPI: vi.fn(), requireScopes: vi.fn(),
    UnauthorizedError, ForbiddenError, getDeprecationWarning: vi.fn(() => null),
  }
})

import { getServerSession } from 'next-auth'
import { authenticateAPI } from '@/lib/api-auth-middleware'
import { prisma8, type FakeCall } from '@/tests/helpers/fake-prisma8'

const mockGetServerSession = getServerSession as any

describe('Reminder API Endpoints', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prisma8.reset()
    mockGetServerSession.mockResolvedValue({
      user: { id: 'user1', email: 'test@example.com' },
    })
    vi.mocked(authenticateAPI).mockResolvedValue({
      userId: 'user1',
      source: 'session',
      scopes: ['*'],
      isAIAgent: false,
      user: { id: 'user1', email: 'test@example.com', name: null, isAIAgent: false },
    })
  })

  describe('POST /api/v1/reminders/[id]/snooze', () => {
    it('should snooze reminder for 15 minutes', async () => {
      const mockReminder = {
        id: 'reminder1',
        userId: 'user1',
        scheduledFor: new Date('2024-01-15T10:00:00Z'),
        retryCount: 0,
        data: {},
      }

      prisma8.answer('ReminderQueue.first', mockReminder)
      prisma8.answer('ReminderQueue.updateFirst', {
        ...mockReminder,
        scheduledFor: new Date('2024-01-15T10:15:00Z'),
      })

      const request = new NextRequest('http://localhost/api/v1/reminders/reminder1/snooze', {
        method: 'POST',
        body: JSON.stringify({ minutes: 15 }),
        headers: { 'Content-Type': 'application/json' },
      })

      const response = await snoozeHandler(request, { params: Promise.resolve({ id: 'reminder1' }) })
      const result = await response.json()

      expect(response.status).toBe(200)
      expect(result.success).toBe(true)
      const [{ where, args }] = prisma8.calls('ReminderQueue.updateFirst')
      expect(where).toEqual([{ id: 'reminder1' }])
      expect(args).toEqual([{
        scheduledFor: expect.any(Date),
        retryCount: 1,
        status: 'pending',
        data: {
          snoozedAt: expect.any(String),
          snoozeCount: 1,
          originalScheduledFor: '2024-01-15T10:00:00.000Z',
        },
      }])
    })

    it('should reject snooze if reminder does not belong to user', async () => {
      const mockReminder = {
        id: 'reminder1',
        userId: 'other-user',
        scheduledFor: new Date('2024-01-15T10:00:00Z'),
      }

      prisma8.answer('ReminderQueue.first',mockReminder)

      const request = new NextRequest('http://localhost/api/v1/reminders/reminder1/snooze', {
        method: 'POST',
        body: JSON.stringify({ minutes: 15 }),
        headers: { 'Content-Type': 'application/json' },
      })

      const response = await snoozeHandler(request, { params: Promise.resolve({ id: 'reminder1' }) })

      expect(response.status).toBe(403)
    })

    it('AWTD-1583 (D37): accepts a sixth snooze — there is no cap, as on iOS and in the core', async () => {
      const mockReminder = {
        id: 'reminder1',
        userId: 'user1',
        scheduledFor: new Date('2024-01-15T10:00:00Z'),
        retryCount: 3,
        data: { snoozeCount: 5 }, // Already snoozed 5 times
      }

      prisma8.answer('ReminderQueue.first',mockReminder)
      prisma8.answer('ReminderQueue.updateFirst', ({ args }: FakeCall) => ({ ...mockReminder, ...(args[0] as object) }))

      const request = new NextRequest('http://localhost/api/v1/reminders/reminder1/snooze', {
        method: 'POST',
        body: JSON.stringify({ minutes: 30 }),
        headers: { 'Content-Type': 'application/json' },
      })

      const response = await snoozeHandler(request, { params: Promise.resolve({ id: 'reminder1' }) })
      const result = await response.json()

      expect(response.status).toBe(200)
      expect(result.snoozeCount).toBe(6)
    })

    it('should validate snooze duration limits', async () => {
      const mockReminder = {
        id: 'reminder1',
        userId: 'user1',
        scheduledFor: new Date('2024-01-15T10:00:00Z'),
        retryCount: 0,
        data: {},
      }

      prisma8.answer('ReminderQueue.first',mockReminder)

      // Test invalid durations
      const invalidDurations = [-5, 0, 10081] // negative, zero, too long (> 1 week)

      for (const minutes of invalidDurations) {
        const request = new NextRequest('http://localhost/api/v1/reminders/reminder1/snooze', {
          method: 'POST',
          body: JSON.stringify({ minutes }),
          headers: { 'Content-Type': 'application/json' },
        })

        const response = await snoozeHandler(request, { params: Promise.resolve({ id: 'reminder1' }) })
        expect(response.status).toBe(400)
      }
    })
  })

  describe('POST /api/v1/reminders/[id]/dismiss', () => {
    it('should dismiss reminder permanently', async () => {
      const mockReminder = {
        id: 'reminder1',
        userId: 'user1',
        taskId: 'task1',
      }

      // The reminder itself, and then none of the task's others.
      prisma8.answer('ReminderQueue.first', ({ where }: FakeCall) => ('id' in (where[0] as object) ? mockReminder : null))
      prisma8.answer('ReminderQueue.deleteFirst', mockReminder)
      prisma8.answer('Task.updateFirst', { id: 'task1' })

      const request = new NextRequest('http://localhost/api/v1/reminders/reminder1/dismiss', {
        method: 'POST',
      })

      const response = await dismissHandler(request, { params: Promise.resolve({ id: 'reminder1' }) })
      const result = await response.json()

      expect(response.status).toBe(200)
      expect(result.success).toBe(true)
      expect(prisma8.calls('ReminderQueue.deleteFirst').map(({ where }) => where)).toEqual([[{ id: 'reminder1' }]])
    })

    it('should dismiss all reminders for a task when dismissAll is true', async () => {
      const mockReminder = {
        id: 'reminder1',
        userId: 'user1',
        taskId: 'task1',
      }

      prisma8.answer('ReminderQueue.first', mockReminder)
      prisma8.answer('ReminderQueue.deleteAndCount', 2)
      prisma8.answer('Task.updateFirst', { id: 'task1' })

      const request = new NextRequest('http://localhost/api/v1/reminders/reminder1/dismiss', {
        method: 'POST',
        body: JSON.stringify({ dismissAll: true }),
        headers: { 'Content-Type': 'application/json' },
      })

      const response = await dismissHandler(request, { params: Promise.resolve({ id: 'reminder1' }) })
      const result = await response.json()

      expect(response.status).toBe(200)
      expect(result.success).toBe(true)
      expect(result.dismissedCount).toBe(2)
    })
  })

  describe('GET /api/reminders/status', () => {
    it('should return upcoming reminders for user', async () => {
      const mockReminders = [
        {
          id: 'reminder1',
          scheduledFor: new Date('2024-01-15T15:00:00Z'),
          type: 'due_reminder',
          task: {
            id: 'task1',
            title: 'Important Task',
            dueDateTime: new Date('2024-01-15T16:00:00Z'),
            lists: [{ name: 'Work' }],
          },
        },
        {
          id: 'reminder2',
          scheduledFor: new Date('2024-01-16T09:00:00Z'),
          type: 'daily_digest',
        },
      ]

      prisma8.answer('ReminderQueue.all',mockReminders)
      prisma8.answer('ReminderQueue.aggregate', [
        { type: 'due_reminder', count: 1 },
        { type: 'daily_digest', count: 1 },
      ])

      const request = new NextRequest('http://localhost/api/reminders/status')
      const response = await statusHandler(request)
      const result = await response.json()

      expect(response.status).toBe(200)
      expect(result.total).toBe(2)
      expect(result.summary).toEqual({ due_reminder: 1, daily_digest: 1 })
      expect(result.reminders).toHaveLength(2)
      expect(result.reminders[0]).toMatchObject({
        id: 'reminder1',
        type: 'due_reminder',
        scheduledFor: '2024-01-15T15:00:00.000Z',
        task: expect.objectContaining({
          title: 'Important Task',
        }),
      })
    })

    it('should filter reminders by type when specified', async () => {
      const mockReminders = [
        {
          id: 'reminder1',
          scheduledFor: new Date('2024-01-15T15:00:00Z'),
          type: 'due_reminder',
          task: { id: 'task1', title: 'Task 1', lists: [] },
        },
      ]

      prisma8.answer('ReminderQueue.all',mockReminders)
      prisma8.answer('ReminderQueue.aggregate', [{ type: 'due_reminder', count: 1 }])

      const request = new NextRequest('http://localhost/api/reminders/status?type=due_reminder')
      const response = await statusHandler(request)

      expect(response.status).toBe(200)
      expect(prisma8.calls('ReminderQueue.all')).toMatchObject([{
        where: [{ userId: 'user1', status: 'pending' }, { scheduledFor: { gte: expect.any(Date) } }, { type: 'due_reminder' }],
        orderBy: [{ scheduledFor: { asc: true } }],
        limit: 50,
      }])
    })
  })

  describe('Reminder Preferences Integration', () => {
    it('should respect user preferences when processing reminders', async () => {
      // This would be tested in the reminder service, but we can test
      // that the API correctly handles preference-related data
      prisma8.answer('ReminderQueue.all',[])
      prisma8.answer('ReminderQueue.aggregate', [])
      
      const request = new NextRequest('http://localhost/api/reminders/status')
      const response = await statusHandler(request)

      expect(response.status).toBe(200)
      // Additional assertions would depend on how preferences are returned
    })
  })
})