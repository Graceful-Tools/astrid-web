/**
 * GET/PUT /api/v1/users/me/reminder-settings (task 641a7615, decision 3A)
 *
 * The most-used of the five legacy `/api/user/*` endpoints that had no v1
 * successor. Mirrors the legacy shape and validation; the differences are that
 * it takes OAuth as well as a session, and returns the v1 `meta` envelope.
 *
 * The GET is a read that WRITES when nothing exists yet — it seeds defaults.
 * That is legacy behaviour worth keeping (clients rely on always getting a full
 * object back) and worth pinning, because it is surprising.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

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

import { GET, PUT } from '@/app/api/v1/users/me/reminder-settings/route'
import { authenticateAPI } from '@/lib/api-auth-middleware'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

const mockAuth = vi.mocked(authenticateAPI)

const req = (method: 'GET' | 'PUT', body?: unknown) =>
  new NextRequest('http://localhost/api/v1/users/me/reminder-settings', {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
  })

const existing = { userId: 'u1', enablePushReminders: true, defaultReminderTime: 60 }

interface Upsert {
  conflictOn: string[]
  create: Record<string, unknown>
  update: Record<string, unknown>
}
const upserts = () => prisma8.calls('ReminderSettings.upsert').map(({ args }) => args[0] as Upsert)

describe('GET /api/v1/users/me/reminder-settings (task 641a7615)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prisma8.reset()
    mockAuth.mockResolvedValue({ userId: 'u1', source: 'oauth', scopes: ['*'], clientId: 'c1' } as never)
  })

  it('returns the settings with a v1 meta envelope', async () => {
    prisma8.answer('ReminderSettings.first', existing)

    const body = await (await GET(req('GET'))).json()

    expect(body.enablePushReminders).toBe(true)
    expect(body.meta).toMatchObject({ apiVersion: 'v1' })
  })

  it('seeds defaults when the user has none yet', async () => {
    // Legacy behaviour: the GET creates the row. Clients depend on always
    // receiving a complete object rather than null on first read.
    prisma8.answer('ReminderSettings.first', null)
    prisma8.answer('ReminderSettings.createAndCount', 1)
    prisma8.answer('ReminderSettings.firstOrThrow', { userId: 'u1', defaultReminderTime: 60 })

    const body = await (await GET(req('GET'))).json()

    // Two tabs asking first at once must both be answered (ADEV-1574).
    expect(prisma8.calls('ReminderSettings.createAndCount').map(({ args }) => args)).toEqual([
      [[{ userId: 'u1' }], { onConflict: 'skip', conflictOn: ['userId'] }],
    ])
    expect(body.defaultReminderTime).toBe(60)
  })

  it('scopes to the authenticated user', async () => {
    prisma8.answer('ReminderSettings.first', existing)

    await GET(req('GET'))

    expect(prisma8.calls('ReminderSettings.first').map(({ where }) => where)).toEqual([[{ userId: 'u1' }]])
  })
})

describe('PUT /api/v1/users/me/reminder-settings (task 641a7615)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAuth.mockResolvedValue({ userId: 'u1', source: 'session', scopes: ['*'], clientId: null } as never)
    prisma8.reset()
    prisma8.answer('ReminderSettings.upsert', existing)
  })

  it('upserts a partial update', async () => {
    const response = await PUT(req('PUT', { enablePushReminders: false }))

    expect(response.status).toBe(200)
    expect(upserts()).toEqual([{
      conflictOn: ['userId'],
      create: { userId: 'u1', enablePushReminders: false },
      update: { enablePushReminders: false, updatedAt: expect.any(Date) },
    }])
  })

  it('AWTD-1454: a digest time change clears both digest slots so the cron reschedules them', async () => {
    await PUT(req('PUT', { dailyDigestTime: '07:15' }))

    const [{ update }] = upserts()
    expect(update).toMatchObject({ dailyDigestTime: '07:15', nextDailyDigestAt: null, nextWeeklyDigestAt: null })
  })

  it('AWTD-1454: a change to anything else keeps the digest slots', async () => {
    await PUT(req('PUT', { enablePushReminders: false }))

    const [{ update }] = upserts()
    expect(update).not.toHaveProperty('nextDailyDigestAt')
  })

  it('rejects a reminder lead time beyond the 7-day ceiling', async () => {
    // 10080 minutes is the legacy cap. Losing it would let a client schedule a
    // reminder arbitrarily far ahead of the task.
    const response = await PUT(req('PUT', { defaultReminderTime: 10081 }))

    expect(response.status).toBe(400)
    expect(upserts()).toEqual([])
  })

  it('rejects a malformed digest time', async () => {
    const response = await PUT(req('PUT', { dailyDigestTime: '25:00' }))

    expect(response.status).toBe(400)
    expect(upserts()).toEqual([])
  })

  it('allows quiet hours to be cleared with null', async () => {
    const response = await PUT(req('PUT', { quietHoursStart: null }))

    expect(response.status).toBe(200)
  })

  it('rejects an unknown calendar sync mode', async () => {
    const response = await PUT(req('PUT', { calendarSyncType: 'sometimes' }))

    expect(response.status).toBe(400)
  })
})
