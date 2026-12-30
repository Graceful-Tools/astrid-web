import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1574: a browser's first page load reports its language, so a new account opened in several
 * tabs at once creates its reminder settings several times at once. The losers answered 500.
 * Only a real unique index shows what the request that loses the race gets.
 */
const signedIn = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: async () => ({ userId: signedIn.userId, source: 'session', scopes: ['*'] }),
}))
vi.mock('@/app/api/mcp/operations/handlers/shared', () => ({
  resolveMCPActor: async () => ({ userId: signedIn.userId }),
}))

let prisma: PrismaClient
let settings: typeof import('@/app/api/v1/users/me/settings/route')
let reminders: typeof import('@/app/api/v1/users/me/reminder-settings/route')
let mcp: typeof import('@/app/api/mcp/operations/handlers/user-operations')
const prefix = runPrefix('remindersettingsrace')

beforeAll(async () => {
  prisma = await connectAppPrisma()
  settings = await import('@/app/api/v1/users/me/settings/route')
  reminders = await import('@/app/api/v1/users/me/reminder-settings/route')
  mcp = await import('@/app/api/mcp/operations/handlers/user-operations')
})

beforeEach(async () => {
  const user = await prisma.user.create({
    data: buildUserCreate({ email: `${prefix}-${Math.random().toString(36).slice(2)}@example.test` }),
  })
  signedIn.userId = user.id
})

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

const request = (path: string, body?: object) =>
  new NextRequest(`http://localhost/api/v1/users/me/${path}`, body
    ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : undefined)

const row = () => prisma.reminderSettings.findUnique({ where: { userId: signedIn.userId } })

// Several rounds, because one round can happen to run in order.
const ROUNDS = 10
const TABS = 8

async function firstUseAtOnce(call: (tab: number) => Promise<unknown>) {
  for (let round = 0; round < ROUNDS; round++) {
    await prisma.reminderSettings.deleteMany({ where: { userId: signedIn.userId } })
    const outcomes = await Promise.allSettled(Array.from({ length: TABS }, (_, tab) => call(tab)))
    const answers = outcomes.map(o => (o.status === 'rejected' ? 'threw' : o.value instanceof Response ? o.value.status : 200))
    expect(answers).toEqual(answers.map(() => 200))
    expect(await row()).not.toBeNull()
  }
}

describe('creating the same reminder settings at once (ADEV-1574)', () => {
  // What components/locale-sync.tsx sends on a first page load: no reminder setting in it.
  it('PUT settings answers every tab that reports its language', () =>
    firstUseAtOnce(() => settings.PUT(request('settings', { locale: 'en' }))))

  it('PUT settings answers every tab', () =>
    firstUseAtOnce(() => settings.PUT(request('settings', { reminderSettings: { dailyDigestTimezone: 'Europe/Paris' } }))))

  it('PUT reminder-settings answers every tab', () =>
    firstUseAtOnce(() => reminders.PUT(request('reminder-settings', { dailyDigestTimezone: 'Europe/Paris' }))))

  it('GET reminder-settings answers every tab', () =>
    firstUseAtOnce(() => reminders.GET(request('reminder-settings'))))

  it('the MCP read and update answer every caller', () =>
    firstUseAtOnce(tab => tab % 2
      ? mcp.getUserSettings('token', signedIn.userId)
      : mcp.updateUserSettings('token', { reminderSettings: { defaultReminderTime: 30 } }, signedIn.userId)))

  it('starts from the documented defaults', async () => {
    const body = await (await reminders.GET(request('reminder-settings'))).json()
    expect(body).toMatchObject({
      enablePushReminders: true,
      enableEmailReminders: true,
      defaultReminderTime: 60,
      enableDailyDigest: true,
      dailyDigestTime: '09:00',
      dailyDigestTimezone: 'UTC',
      enableCalendarSync: false,
      calendarSyncType: 'all',
    })
  })

  it('keeps what every request changed, whichever one created the row', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await prisma.reminderSettings.deleteMany({ where: { userId: signedIn.userId } })
      await Promise.all([
        settings.PUT(request('settings', { reminderSettings: { dailyDigestTimezone: 'Europe/Paris' } })),
        settings.PUT(request('settings', { reminderSettings: { defaultReminderTime: 30 } })),
        settings.PUT(request('settings', { reminderSettings: { dailyDigestTime: '07:15' } })),
      ])
      expect(await row()).toMatchObject({
        dailyDigestTimezone: 'Europe/Paris',
        defaultReminderTime: 30,
        dailyDigestTime: '07:15',
      })
    }
  })
})
