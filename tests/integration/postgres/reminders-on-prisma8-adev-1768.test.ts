import type { Prisma, PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createUnsubscribeToken } from '@/lib/unsubscribe-token'
import type { DailyDigestData, TaskReminderData } from '@/types/reminder'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1768: reminders moved from Prisma 7 to Prisma 8. Written against the Prisma 7 code and passed
 * there first. Rows are seeded and read back with Prisma 7, so what was stored is checked too.
 */
const caller = vi.hoisted(() => ({ id: '' }))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({ userId: caller.id, source: 'oauth', scopes: ['*'] })),
}))
vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => ({ user: { id: caller.id } })),
}))

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const prefix = runPrefix('reminders-prisma8')
const fromNow = (ms: number) => new Date(Date.now() + ms)

let prisma: PrismaClient
let me = ''
let other = ''
let listId = ''

const person = async (name: string) =>
  (await prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}@example.test`, name }) })).id
const newTask = (extra: Partial<Prisma.TaskCreateInput> = {}) =>
  prisma.task.create({ data: buildTaskCreate(me, listId, { title: `${prefix} task`, assignee: { connect: { id: me } }, ...extra }) })
const remind = (taskId: string, extra: Partial<Prisma.ReminderQueueUncheckedCreateInput> = {}) =>
  prisma.reminderQueue.create({
    data: { taskId, userId: me, scheduledFor: fromNow(-MINUTE), type: 'due_reminder', ...extra },
  })
const rowsFor = (taskId: string) => prisma.reminderQueue.findMany({ where: { taskId }, orderBy: { scheduledFor: 'asc' } })
const reminder = (id: string) => prisma.reminderQueue.findUnique({ where: { id } })
const settingsOf = (userId: string) => prisma.reminderSettings.findUnique({ where: { userId } })
const reminderSent = async (id: string) => (await prisma.task.findUniqueOrThrow({ where: { id } })).reminderSent

beforeAll(async () => {
  prisma = await connectAppPrisma()
}, 60_000)

let people = 0
beforeEach(async () => {
  people += 1
  // Anything a test left due would be sent by the next one.
  await cleanupPrefix(prisma, prefix)
  me = await person(`me${people}`)
  other = await person(`other${people}`)
  caller.id = me
  listId = (await prisma.taskList.create({ data: { ...buildListCreate(me), name: 'Home' } })).id
})

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('scheduling (ADEV-1768)', () => {
  const load = () => import('@/lib/reminder-scheduling')
  const fields = (task: Awaited<ReturnType<typeof newTask>>) => ({ ...task, reminderType: task.reminderType ?? null })

  it('replaces what was pending when the due date moves, and leaves sent rows and other tasks alone', async () => {
    const { rescheduleRemindersForUpdate } = await load()
    const before = await newTask({ dueDateTime: fromNow(DAY) })
    const bystander = await remind((await newTask()).id, { scheduledFor: fromNow(DAY) })
    const pending = await remind(before.id, { scheduledFor: fromNow(DAY) })
    const sent = await remind(before.id, { status: 'sent' })
    const due = fromNow(2 * DAY)

    await rescheduleRemindersForUpdate({ before: fields(before), after: fields({ ...before, dueDateTime: due }) })

    expect((await reminder(pending.id))?.status).toBe('cancelled')
    expect((await reminder(sent.id))?.status).toBe('sent')
    expect((await reminder(bystander.id))?.status).toBe('pending')
    const queued = (await rowsFor(before.id)).filter(row => row.status === 'pending')
    const data = { taskTitle: before.title, taskId: before.id, source: 'automatic_update' }
    expect(queued).toMatchObject([
      { userId: me, type: 'due_reminder', scheduledFor: new Date(due.getTime() - 15 * MINUTE), retryCount: 0, data },
      { userId: me, type: 'overdue_reminder', scheduledFor: new Date(due.getTime() + 60 * MINUTE), retryCount: 0, data },
    ])
    expect(queued[0].data).toEqual(data)
  })

  it('does not queue the same reminder twice when asked to check', async () => {
    const { scheduleReminders } = await load()
    const task = await newTask()
    const args = {
      taskId: task.id, taskTitle: task.title, userId: me, checkDuplicates: true, reminderTypeLabel: 'push',
      reminders: [{ scheduledFor: fromNow(DAY), type: 'due_reminder' as const, source: 'explicit' }],
    }
    await scheduleReminders(args)
    await scheduleReminders(args)
    expect(await rowsFor(task.id)).toMatchObject([{ data: { source: 'explicit', reminderType: 'push' } }])
    // A cancelled one does not count as already there.
    await prisma.reminderQueue.updateMany({ where: { taskId: task.id }, data: { status: 'cancelled' } })
    await scheduleReminders(args)
    expect((await rowsFor(task.id)).map(row => row.status).sort()).toEqual(['cancelled', 'pending'])
  })
})

describe('snoozing and dismissing (ADEV-1768)', () => {
  const post = async (route: 'snooze' | 'dismiss', id: string, body: object) => {
    const { POST } = route === 'snooze'
      ? await import('@/app/api/v1/reminders/[id]/snooze/route')
      : await import('@/app/api/v1/reminders/[id]/dismiss/route')
    const request = new NextRequest(`http://localhost/api/v1/reminders/${id}/${route}`, { method: 'POST', body: JSON.stringify(body) })
    const response = await POST(request, { params: Promise.resolve({ id }) })
    return { status: response.status, body: await response.json() }
  }

  it('snoozes twice, keeping when it was first due and what else the row held', async () => {
    const first = fromNow(-MINUTE)
    const { id } = await remind((await newTask()).id, { scheduledFor: first, status: 'sent', data: { source: 'explicit' } })

    const { status, body } = await post('snooze', id, { minutes: 15 })
    expect(status).toBe(200)
    const once = await reminder(id)
    expect(body).toMatchObject({ success: true, snoozeCount: 1, scheduledFor: once?.scheduledFor.toISOString() })
    expect(once).toMatchObject({ status: 'pending', retryCount: 1 })

    await post('snooze', id, { minutes: 30 })
    const twice = await reminder(id)
    expect(twice?.retryCount).toBe(2)
    expect(twice!.scheduledFor.getTime()).toBeGreaterThan(Date.now() + 29 * MINUTE)
    expect(twice?.data).toEqual({
      source: 'explicit', snoozeCount: 2, snoozedAt: expect.stringMatching(/^\d{4}-.*Z$/), originalScheduledFor: first.toISOString(),
    })
  })

  it("leaves somebody else's reminder alone, and does not find one that is gone", async () => {
    const { id } = await remind((await newTask()).id)
    caller.id = other
    expect((await post('snooze', id, { minutes: 15 })).status).toBe(403)
    expect((await post('dismiss', id, { dismissAll: true })).status).toBe(403)
    expect(await reminder(id)).toMatchObject({ status: 'pending', retryCount: 0 })
    expect((await post('snooze', 'gone', { minutes: 15 })).status).toBe(404)
    expect((await post('dismiss', 'gone', {})).status).toBe(404)
  })

  it('marks the task only when its last pending reminder is dismissed', async () => {
    const task = await newTask()
    const [one, two] = [await remind(task.id), await remind(task.id)]
    expect((await post('dismiss', one.id, {})).body).toMatchObject({ success: true, dismissedCount: 1 })
    expect(await reminder(one.id)).toBeNull()
    expect(await reminderSent(task.id)).toBe(false)
    await post('dismiss', two.id, {})
    expect(await reminderSent(task.id)).toBe(true)
  })

  it("dismisses all of the caller's pending reminders on the task, and nobody else's", async () => {
    const task = await newTask()
    const [one] = [await remind(task.id), await remind(task.id)]
    const kept = [
      await remind(task.id, { status: 'sent' }),
      await remind(task.id, { userId: other }),
      await remind((await newTask()).id),
    ]
    expect((await post('dismiss', one.id, { dismissAll: true })).body).toMatchObject({ dismissedCount: 2 })
    const left = await prisma.reminderQueue.findMany({ where: { userId: { in: [me, other] } } })
    expect(left.map(row => row.id).sort()).toEqual(kept.map(row => row.id).sort())
    expect(await reminderSent(task.id)).toBe(true)
  })
})

describe('listing what is coming (ADEV-1768)', () => {
  it.each([
    ['v1', () => import('@/app/api/v1/reminders/route')],
    ['legacy', () => import('@/app/api/reminders/status/route')],
  ])('the %s route answers the same rows, counts and order', async (_name, route) => {
    const { GET } = await route()
    const ask = async (query = '') => {
      const response = await GET(new NextRequest(`http://localhost/x${query}`), { params: Promise.resolve({}) } as never)
      expect(response.status).toBe(200)
      return response.json()
    }
    expect(await ask()).toMatchObject({ reminders: [], summary: {}, total: 0 })

    const due = fromNow(DAY)
    const task = await newTask({ description: 'details', dueDateTime: due, priority: 2 })
    const later = await remind(task.id, { scheduledFor: fromNow(2 * DAY), type: 'overdue_reminder' })
    const sooner = await remind(task.id, { scheduledFor: fromNow(DAY), data: { snoozeCount: 3 }, retryCount: 3 })
    await remind(task.id, { scheduledFor: fromNow(-DAY) })
    await remind(task.id, { scheduledFor: fromNow(DAY), status: 'sent' })
    await remind(task.id, { scheduledFor: fromNow(DAY), userId: other })

    const shown = (row: typeof later, snoozeCount: number) => ({
      id: row.id, type: row.type, scheduledFor: row.scheduledFor.toISOString(), retryCount: row.retryCount, snoozeCount,
      task: {
        id: task.id, title: task.title, description: 'details', dueDateTime: due.toISOString(), priority: 2, completed: false, listNames: ['Home'],
      },
    })
    const { reminders, summary, total } = await ask()
    expect(reminders).toEqual([shown(sooner, 3), shown(later, 0)])
    expect(summary).toEqual({ due_reminder: 1, overdue_reminder: 1 })
    expect(total).toBe(2)

    // The filter narrows the rows, not the counts.
    const filtered = await ask('?type=overdue_reminder')
    expect(filtered.reminders).toEqual([shown(later, 0)])
    expect(filtered.summary).toEqual(summary)
    expect((await ask('?limit=1')).reminders).toEqual([shown(sooner, 3)])
  })
})

describe('settings (ADEV-1768)', () => {
  const load = () => import('@/app/api/v1/users/me/reminder-settings/route')
  const ask = async (body?: object) => {
    const { GET, PUT } = await load()
    const url = 'http://localhost/api/v1/users/me/reminder-settings'
    const response = body
      ? await PUT(new NextRequest(url, { method: 'PUT', body: JSON.stringify(body) }), {} as never)
      : await GET(new NextRequest(url), {} as never)
    expect(response.status).toBe(200)
    const { meta, ...settings } = await response.json()
    expect(meta).toEqual({ apiVersion: 'v1', authSource: 'oauth' })
    return settings
  }
  const stored = async () => JSON.parse(JSON.stringify(await settingsOf(me)))

  it('answers every column, from the first read on', async () => {
    const answer = await ask()
    expect(answer).toEqual(await stored())
    expect(answer).toMatchObject({ enableDailyDigest: true, dailyDigestTime: '09:00', quietHoursStart: null, nextDailyDigestAt: null })
    expect(answer.id).toMatch(/^c[a-z0-9]{24}$/)
  })

  it('creates on the first write and changes only what is sent after that', async () => {
    expect(await ask({ quietHoursStart: '22:00' })).toEqual(await stored())
    await prisma.reminderSettings.update({
      where: { userId: me }, data: { nextDailyDigestAt: fromNow(DAY), nextWeeklyDigestAt: fromNow(DAY), updatedAt: fromNow(-DAY) },
    })
    expect(await ask({ enablePushReminders: false })).toEqual(await stored())
    const kept = await settingsOf(me)
    expect(kept).toMatchObject({ enablePushReminders: false, enableEmailReminders: true, quietHoursStart: '22:00' })
    expect(kept?.nextDailyDigestAt).not.toBeNull()
    expect(kept!.updatedAt.getTime()).toBeGreaterThan(Date.now() - MINUTE)

    await ask({ dailyDigestTime: '07:15', quietHoursStart: null })
    expect(await settingsOf(me)).toMatchObject({
      dailyDigestTime: '07:15', quietHoursStart: null, nextDailyDigestAt: null, nextWeeklyDigestAt: null, enablePushReminders: false,
    })
  })

  it('the signed email link turns off email for that person only', async () => {
    const { GET, POST } = await import('@/app/api/settings/reminders/unsubscribe/route')
    const url = (userId: string) => `http://localhost/x?${new URLSearchParams({ userId, token: createUnsubscribeToken(userId) })}`
    expect((await GET(new NextRequest(url(me)))).status).toBe(404)
    await prisma.reminderSettings.createMany({ data: [{ userId: me }, { userId: other }] })
    expect((await GET(new NextRequest(url(me)))).status).toBe(200)
    expect(await settingsOf(me)).toMatchObject({ enableEmailReminders: false, enablePushReminders: true })
    expect(await settingsOf(other)).toMatchObject({ enableEmailReminders: true })
    const body = JSON.stringify({ userId: other, token: createUnsubscribeToken(other) })
    expect((await POST(new NextRequest('http://localhost/x', { method: 'POST', body }))).status).toBe(200)
    expect(await settingsOf(other)).toMatchObject({ enableEmailReminders: false })
  })
})

describe('the reminder job (ADEV-1768)', () => {
  const sent = { emails: [] as TaskReminderData[], pushes: [] as Array<{ userId: string; title: string }>, daily: [] as DailyDigestData[], weekly: [] as Array<Omit<DailyDigestData, 'dueTodayTasks'>> }
  let emailFails = false
  const service = async () => {
    const { ReminderService } = await import('@/lib/reminder-service')
    return new ReminderService(
      {
        sendTaskReminder: async data => {
          if (emailFails) throw new Error('mail is down')
          sent.emails.push(data)
        },
        sendDailyDigest: async data => { sent.daily.push(data) },
        sendWeeklyDigest: async data => { sent.weekly.push(data) },
      },
      { sendNotification: async (userId, { title }) => { sent.pushes.push({ userId, title }) } },
    )
  }

  beforeEach(() => {
    emailFails = false
    for (const box of Object.values(sent)) box.length = 0
  })

  it('sends each reminder once when two runs overlap, and records it', async () => {
    const tasks = []
    for (let i = 0; i < 6; i++) tasks.push(await newTask({ title: `${prefix} ${i}`, dueDateTime: fromNow(10 * MINUTE) }))
    for (const task of tasks) await remind(task.id, { data: { source: 'explicit' } })
    const notYet = await remind(tasks[0].id, { scheduledFor: fromNow(DAY) })
    const overdueKind = await remind(tasks[0].id, { type: 'overdue_reminder' })

    const runs = await Promise.all([(await service()).processDueReminders(), (await service()).processDueReminders()])

    expect(sent.emails.map(email => email.taskId).sort()).toEqual(tasks.map(task => task.id).sort())
    expect(sent.pushes.map(push => push.userId)).toEqual(tasks.map(() => me))
    expect(runs[0].sent + runs[1].sent).toBe(6)
    const [row] = await prisma.reminderQueue.findMany({ where: { taskId: tasks[1].id } })
    expect(row).toMatchObject({ status: 'sent', data: { source: 'explicit', sentAt: expect.stringMatching(/Z$/) } })
    expect(await reminderSent(tasks[1].id)).toBe(true)
    for (const { id } of [notYet, overdueKind]) expect((await reminder(id))?.status).toBe('pending')
  })

  it('tells the email about the task, its lists, its link and the people on them', async () => {
    const [onList, inProject] = [await person(`onList${people}`), await person(`inProject${people}`)]
    const project = await prisma.project.create({
      data: { name: `${prefix} project`, color: '#3b82f6', ownerId: other, members: { create: { userId: inProject, role: 'member' } } },
    })
    await prisma.taskList.update({
      where: { id: listId }, data: { projectId: project.id, listMembers: { create: { userId: onList, role: 'member' } } },
    })
    await prisma.user.update({ where: { id: me }, data: { locale: 'de' } })
    const task = await newTask({ dueDateTime: fromNow(10 * MINUTE), reminderType: 'email' })
    const code = `${people}${Date.now()}`.slice(-10)
    await prisma.shortcode.create({ data: { code, targetId: task.id, targetType: 'task', userId: me } })
    await remind(task.id)

    await (await service()).processDueReminders()

    expect(sent.pushes).toEqual([])
    expect(sent.emails).toHaveLength(1)
    const [{ collaborators, ...email }] = sent.emails
    expect(email).toEqual({
      taskId: task.id, title: task.title, dueDateTime: task.dueDateTime, assigneeEmail: `${prefix}-me${people}@example.test`,
      assigneeName: `me${people}`, listNames: ['Home'], listId, shortcode: code, locale: 'de',
    })
    const byId = new Map(collaborators?.map(({ id, ...rest }) => [id, rest]))
    expect(byId).toEqual(new Map([
      [onList, { name: `onList${people}`, email: `${prefix}-onList${people}@example.test` }],
      [other, { name: `other${people}`, email: '' }],
      [inProject, { name: `inProject${people}`, email: '' }],
    ]))
  })

  it('follows the settings somebody saved', async () => {
    await prisma.reminderSettings.create({ data: { userId: me, enableEmailReminders: false } })
    await remind((await newTask({ dueDateTime: fromNow(-MINUTE) })).id)
    await (await service()).processDueReminders()
    expect(sent.emails).toEqual([])
    expect(sent.pushes).toHaveLength(1)
  })

  it('puts off a reminder in quiet hours, and one for a task due in more than a week', async () => {
    const hhmm = (ms: number) => fromNow(ms).toISOString().slice(11, 16)
    await prisma.reminderSettings.create({ data: { userId: me, quietHoursStart: hhmm(-60 * MINUTE), quietHoursEnd: hhmm(60 * MINUTE) } })
    const quiet = await remind((await newTask()).id)
    const far = fromNow(30 * DAY)
    const early = await remind((await newTask({ dueDateTime: far, assignee: { connect: { id: other } } })).id, { userId: other })

    expect(await (await service()).processDueReminders()).toMatchObject({ sent: 0, deferred: 2 })

    const postponed = await reminder(quiet.id)
    expect(postponed).toMatchObject({ status: 'pending', retryCount: 1 })
    expect(postponed!.scheduledFor.getTime()).toBeGreaterThan(Date.now())
    expect(await reminder(early.id)).toMatchObject({ status: 'pending', scheduledFor: new Date(far.getTime() - 7 * DAY) })
  })

  it('takes back a claim a stopped run left, by when the row was last changed', async () => {
    const task = await newTask()
    const stuck = await remind(task.id, { status: 'sending', scheduledFor: fromNow(DAY), updatedAt: fromNow(-11 * MINUTE) })
    const alive = await remind(task.id, { status: 'sending', scheduledFor: fromNow(DAY), updatedAt: fromNow(-9 * MINUTE) })
    const abandoned = await remind(task.id, { scheduledFor: fromNow(-8 * DAY) })

    expect(await (await service()).processDueReminders()).toMatchObject({ staleReleased: 1, expired: 1, due: 0 })

    expect((await reminder(stuck.id))?.status).toBe('pending')
    expect((await reminder(alive.id))?.status).toBe('sending')
    expect((await reminder(abandoned.id))?.status).toBe('expired')
  })

  it('stamps the claim itself, so the run that holds it is not taken for a stopped one', async () => {
    const { id } = await remind((await newTask()).id, { updatedAt: fromNow(-DAY) })
    let claimed: Awaited<ReturnType<typeof reminder>> = null
    const { ReminderService } = await import('@/lib/reminder-service')
    await new ReminderService(
      { sendTaskReminder: async () => {}, sendDailyDigest: async () => {}, sendWeeklyDigest: async () => {} },
      { sendNotification: async () => { claimed = await reminder(id) } },
    ).processDueReminders()
    expect(claimed).toMatchObject({ status: 'sending' })
    expect(claimed!.updatedAt.getTime()).toBeGreaterThan(Date.now() - MINUTE)
  })

  it('records a failed send and tries it again later, three times at most', async () => {
    emailFails = true
    const { id } = await remind((await newTask()).id, { data: { source: 'explicit' } })
    const tired = await remind((await newTask()).id, { status: 'failed', retryCount: 3 })
    const job = await service()

    expect(await job.processDueReminders()).toMatchObject({ failed: 1, sent: 0 })
    expect(await reminder(id)).toMatchObject({
      status: 'failed', retryCount: 1, data: { source: 'explicit', lastError: 'mail is down', lastAttempt: expect.stringMatching(/Z$/) },
    })

    expect(await job.retryFailedReminders()).toEqual({ eligible: 1, rescheduled: 1, failed: 0 })
    const retry = await reminder(id)
    expect(retry?.status).toBe('pending')
    expect(Math.abs(retry!.scheduledFor.getTime() - Date.now() - 2 * MINUTE)).toBeLessThan(MINUTE)
    expect((await reminder(tired.id))?.status).toBe('failed')
  })

  describe('digests', () => {
    // Wednesday 08:30 in Los Angeles. Only the date is faked: the database needs real timers.
    const NOW = new Date('2026-07-15T15:30:00Z')
    const settings = { enableDailyDigest: true, dailyDigestTime: '08:30', dailyDigestTimezone: 'America/Los_Angeles' }
    const due = async (name: string, at: string, extra: Partial<Prisma.TaskCreateInput> = {}) =>
      newTask({ title: `${prefix} ${name}`, dueDateTime: new Date(at), ...extra })
    const names = (tasks: TaskReminderData[]) => tasks.map(task => task.title.slice(prefix.length + 1)).sort()

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: NOW })
      return () => { vi.useRealTimers() }
    })

    it('go out once when two runs overlap, with the tasks of the days on the reader’s clock', async () => {
      await prisma.reminderSettings.create({ data: { userId: me, ...settings, nextDailyDigestAt: NOW } })
      await due('yesterday late', '2026-07-15T06:30:00Z')
      await due('tonight', '2026-07-16T05:00:00Z')
      await due('today', '2026-07-15T00:00:00Z', { isAllDay: true })
      await due('tomorrow', '2026-07-16T00:00:00Z', { isAllDay: true })
      await due('tomorrow evening', '2026-07-17T05:00:00Z')
      await due('yesterday', '2026-07-14T00:00:00Z', { isAllDay: true })
      await due('the day after', '2026-07-17T00:00:00Z', { isAllDay: true })
      await due('done', '2026-07-15T20:00:00Z', { completed: true })
      await due('theirs', '2026-07-15T20:00:00Z', { assignee: { connect: { id: other } } })

      await Promise.all([(await service()).processDailyDigests(), (await service()).processDailyDigests()])

      expect(sent.daily).toHaveLength(1)
      const [digest] = sent.daily
      expect(names(digest.dueTodayTasks)).toEqual(['today', 'tonight'])
      expect(names(digest.dueTomorrowTasks)).toEqual(['tomorrow', 'tomorrow evening'])
      expect(names(digest.overdueTasks)).toEqual(['yesterday', 'yesterday late'])
      expect(digest.dueTodayTasks.find(task => task.isAllDay)).toEqual({
        taskId: expect.any(String), title: `${prefix} today`, dueDateTime: new Date('2026-07-15T00:00:00Z'), isAllDay: true, listNames: ['Home'],
      })
      expect(digest).toMatchObject({ userId: me, userEmail: `${prefix}-me${people}@example.test`, timeZone: 'America/Los_Angeles', locale: null })
      expect((await settingsOf(me))?.nextDailyDigestAt).toEqual(new Date('2026-07-16T15:30:00Z'))
      expect((await settingsOf(me))?.nextWeeklyDigestAt).toBeNull()
    })

    it('get their next slot when they have none, and skip one that is switched off or hours late', async () => {
      await prisma.reminderSettings.create({ data: { userId: me, ...settings, dailyDigestTime: '09:00' } })
      await prisma.reminderSettings.create({ data: { userId: other, ...settings, enableDailyDigest: false } })
      const late = await person(`late${people}`)
      await prisma.reminderSettings.create({ data: { userId: late, ...settings, nextDailyDigestAt: new Date('2026-07-15T12:00:00Z') } })
      await due('late', '2026-07-15T20:00:00Z', { assignee: { connect: { id: late } } })

      const job = await service()
      await job.processDailyDigests()
      await job.processWeeklyDigests()

      expect(sent.daily).toEqual([])
      expect(await settingsOf(me)).toMatchObject({
        nextDailyDigestAt: new Date('2026-07-15T16:00:00Z'), nextWeeklyDigestAt: new Date('2026-07-20T16:00:00Z'),
      })
      expect(await settingsOf(other)).toMatchObject({ nextDailyDigestAt: null, nextWeeklyDigestAt: null })
      expect((await settingsOf(late))?.nextDailyDigestAt).toEqual(new Date('2026-07-16T15:30:00Z'))
    })

    it('list the week ahead from now, soonest first', async () => {
      await prisma.reminderSettings.create({ data: { userId: me, ...settings, nextWeeklyDigestAt: NOW } })
      await due('sunday', '2026-07-19T20:00:00Z')
      await due('friday', '2026-07-17T20:00:00Z')
      await due('earlier today', '2026-07-15T14:00:00Z')
      await due('today', '2026-07-15T00:00:00Z', { isAllDay: true })
      await due('in a week', '2026-07-22T20:00:00Z')

      await (await service()).processWeeklyDigests()

      expect(sent.weekly).toHaveLength(1)
      const titles = sent.weekly[0].upcomingTasks.map(task => task.title.slice(prefix.length + 1))
      expect(titles).toEqual(['today', 'friday', 'sunday'])
      expect((await settingsOf(me))?.nextWeeklyDigestAt).toEqual(new Date('2026-07-20T15:30:00Z'))
    })
  })
})
