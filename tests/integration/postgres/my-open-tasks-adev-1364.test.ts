import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1364: "What are my three most important tasks today?" on an account with hundreds of lists.
 * Real rows, because the two parts turn on how Postgres compares and sorts missing dates.
 */
const LISTS = 300
const NOW = new Date('2026-12-28T20:00:00Z')
// 20:00 UTC is Monday noon in Los Angeles and already Tuesday morning in Auckland.
const LA = 'America/Los_Angeles'
const prefix = runPrefix('myopentasks')

let prisma: PrismaClient
let lib: typeof import('@/lib/tasks/my-open-tasks')
let me: string
let lists: string[]

const titles = (part: { tasks: Array<{ title: string }> }) => part.tasks.map(task => task.title)

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  prisma = await connectAppPrisma()
  lib = await import('@/lib/tasks/my-open-tasks')
  const person = (name: string) => prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}@example.test` }) })
  me = (await person('me')).id
  const other = (await person('other')).id

  await prisma.taskList.createMany({
    data: Array.from({ length: LISTS }, (_, i) => ({ ownerId: me, name: `List ${i}`, color: '#2563eb' })),
  })
  lists = (await prisma.taskList.findMany({ where: { ownerId: me }, select: { id: true }, orderBy: { id: 'asc' } })).map(list => list.id)

  const task = (title: string, listId: string, data: object = {}) =>
    prisma.task.create({
      data: { title, creatorId: me, assigneeId: me, priority: 0, isAllDay: false, lists: { connect: { id: listId } }, ...data },
    })
  await task('Pay rent', lists[7], { priority: 3, isAllDay: true, dueDateTime: new Date('2026-12-28T00:00:00Z') })
  await task('Send contract', lists[150], { priority: 3, dueDateTime: new Date('2026-12-27T18:00:00Z') })
  // 9pm Monday in Los Angeles, which is Tuesday in UTC.
  await task('Call mum', lists[299], { priority: 2, dueDateTime: new Date('2026-12-29T05:00:00Z') })
  await task('Tomorrow all day', lists[20], { priority: 3, isAllDay: true, dueDateTime: new Date('2026-12-29T00:00:00Z') })
  await task('Plan launch', lists[21], { priority: 3 })
  await task('Done already', lists[1], { priority: 3, completed: true, dueDateTime: NOW })
  await task('Not mine', lists[2], { priority: 3, assigneeId: other, dueDateTime: NOW })
  await task('Nobody has it', lists[2], { priority: 3, assigneeId: null, dueDateTime: NOW })
  for (let i = 0; i < 40; i++) await task(`Someday ${i}`, lists[i], { description: 'x'.repeat(5000) })
}, 60_000)

afterAll(async () => {
  vi.useRealTimers()
  if (!prisma) return
  await prisma.task.deleteMany({ where: { creatorId: me } })
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe("a person's own open tasks (ADEV-1364)", () => {
  it('puts the three that matter today first, in an answer small enough to read', async () => {
    const found = await lib.loadMyOpenTasks({ userId: me, timeZone: LA, now: NOW })
    expect(found.today).toBe('2026-12-28')
    expect(titles(found.overdueOrDueToday)).toEqual(['Send contract', 'Pay rent', 'Call mum'])
    expect(found.overdueOrDueToday.tasks[0]).toMatchObject({ due: '2026-12-27 10:00', overdue: true, lists: [expect.stringMatching(/^List /)] })
    expect(found.overdueOrDueToday.tasks[1]).not.toHaveProperty('overdue')
    expect(found.overdueOrDueToday.tasks[2].due).toBe('2026-12-28 21:00')
    // Thirty-three tasks, each with a 5,000-character description to cut.
    expect(JSON.stringify(found).length).toBeLessThan(16_000)
  })

  it('gives enough to weigh tasks that have no date, and all of them when there are few', async () => {
    const owner = (await prisma.user.create({ data: buildUserCreate({ email: `${prefix}-few@example.test` }) })).id
    const add = (title: string, data: object = {}) =>
      prisma.task.create({ data: { title, creatorId: me, assigneeId: owner, priority: 0, ...data } })
    const [key] = await Promise.all([
      add('Answer the agent', { description: 'Which  plan?\nPick one.', attentionReason: 'agent_question' }),
      ...Array.from({ length: 25 }, (_, i) => add(`Task ${i}`)),
    ])
    const [stuck, finished] = await Promise.all([add('Stuck'), add('Finished', { completed: true })])
    await prisma.taskDependency.createMany({
      data: [stuck, finished].map(blocked => ({ blockedTaskId: blocked.id, blockingTaskId: key.id })),
    })

    const { laterOrNoDate } = await lib.loadMyOpenTasks({ userId: owner, timeZone: LA, now: NOW })
    expect(laterOrNoDate.tasks).toHaveLength(27)
    const named = (title: string) => laterOrNoDate.tasks.find(task => task.title === title)
    expect(named('Answer the agent')).toMatchObject({ about: 'Which plan? Pick one.', needsYou: 'agent_question', blocksOthers: 1 })
    expect(named('Stuck')).toMatchObject({ waitsForOthers: 1 })
    expect(named('Task 3')).not.toHaveProperty('about')
  })

  it('keeps later and undated tasks, by priority, with the full count', async () => {
    const { laterOrNoDate } = await lib.loadMyOpenTasks({ userId: me, timeZone: LA, now: NOW, limit: 5 })
    expect(laterOrNoDate.total).toBe(42)
    expect(laterOrNoDate.tasks).toHaveLength(5)
    expect(titles(laterOrNoDate).slice(0, 2)).toEqual(['Tomorrow all day', 'Plan launch'])
  })

  it("reads today on the person's own clock", async () => {
    const auckland = await lib.loadMyOpenTasks({ userId: me, timeZone: 'Pacific/Auckland', now: NOW })
    expect(auckland.today).toBe('2026-12-29')
    expect(titles(auckland.overdueOrDueToday)).toContain('Tomorrow all day')
  })

  it('narrows to one list', async () => {
    const found = await lib.loadMyOpenTasks({ userId: me, timeZone: LA, now: NOW, listId: lists[7] })
    expect(titles(found.overdueOrDueToday)).toEqual(['Pay rent'])
    expect(found.laterOrNoDate.total).toBe(1)
  })

  it('uses the zone they saved, then where they are, and never a made-up one', async () => {
    expect(await lib.personTimeZone(me, LA)).toBe(LA)
    expect(await lib.personTimeZone(me, 'Not/AZone')).toBe('UTC')
    await prisma.reminderSettings.create({ data: { userId: me, dailyDigestTimezone: 'Europe/Paris' } })
    expect(await lib.personTimeZone(me, LA)).toBe('Europe/Paris')
  })
})
