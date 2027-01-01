import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1695: one notification everywhere. Real rows, because what matters here is what the queries
 * match: whose rows are cleared, which tasks have nothing unread left, and whose comments are quoted.
 * Only delivery is replaced.
 */
const { sendCleared, broadcast } = vi.hoisted(() => ({
  sendCleared: vi.fn(async () => undefined), broadcast: vi.fn(async () => undefined),
}))
vi.mock('@/lib/push-notification-service', () => ({
  PushNotificationService: class {
    sendCleared = sendCleared
  },
}))
vi.mock('@/lib/sse-utils', () => ({ broadcastToUsers: broadcast }))

const prefix = runPrefix('inbox')

let prisma: PrismaClient
let inbox: typeof import('@/services/notification-inbox.service')

const person = (name: string) =>
  prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}@example.test` }) })
const taskOf = (creatorId: string, more = {}) =>
  prisma.task.create({ data: { title: `${prefix} task`, creatorId, ...more } })
const notify = (userId: string, taskId: string, more = {}) =>
  prisma.notification.create({ data: { userId, taskId, kind: 'commented', ...more } })
const unreadOf = (userId: string) => prisma.notification.count({ where: { userId, readAt: null } })

const rowsOf = (userId: string) => prisma.notification.findMany({
  where: { userId },
  include: {
    task: {
      select: {
        identifier: true, title: true, completed: true, statusRole: true,
        assigneeId: true, attentionReason: true, attentionAt: true,
      },
    },
  },
})

beforeAll(async () => {
  prisma = await connectAppPrisma()
  inbox = await import('@/services/notification-inbox.service')
}, 60_000)

beforeEach(() => vi.clearAllMocks())

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('clearing notifications (ADEV-1695)', () => {
  it("clears a whole task, leaves everything else, and tells the person's other devices", async () => {
    const [me, other] = [await person('me'), await person('other')]
    const [dealtWith, untouched] = [await taskOf(me.id), await taskOf(me.id)]
    await notify(me.id, dealtWith.id)
    await notify(me.id, dealtWith.id)
    await notify(me.id, untouched.id)
    await notify(other.id, dealtWith.id)

    expect(await inbox.clearNotifications(me.id, { ids: [], taskIds: [dealtWith.id], channelIds: [] })).toBe(2)

    expect(await unreadOf(me.id)).toBe(1)
    expect(await unreadOf(other.id)).toBe(1)
    const cleared = { all: false, taskIds: [dealtWith.id], channelIds: [], unreadCount: 1 }
    expect(broadcast).toHaveBeenCalledExactlyOnceWith([me.id], { type: 'notifications_updated', data: { cleared } })
    expect(sendCleared).toHaveBeenCalledExactlyOnceWith(me.id, cleared)

    // Nothing left to clear: no second round of pushes, so two devices cannot answer each other.
    expect(await inbox.clearNotifications(me.id, { ids: [], taskIds: [dealtWith.id], channelIds: [] })).toBe(0)
    expect(sendCleared).toHaveBeenCalledTimes(1)
  })

  it('keeps the OS notification of a task that still has something unread', async () => {
    const me = await person('partly')
    const task = await taskOf(me.id)
    const first = await notify(me.id, task.id)
    await notify(me.id, task.id)

    await inbox.clearNotifications(me.id, { ids: [first.id], taskIds: [], channelIds: [] })
    expect(sendCleared).toHaveBeenCalledWith(me.id, { all: false, taskIds: [], channelIds: [], unreadCount: 1 })

    await inbox.clearNotifications(me.id, { all: true })
    expect(sendCleared).toHaveBeenLastCalledWith(me.id, { all: true, taskIds: [], channelIds: [], unreadCount: 0 })
  })
})

describe('what a row says (ADEV-1695)', () => {
  it('quotes the comment to somebody who can read the task, and only names it to somebody who left', async () => {
    const [me, left] = [await person('reader'), await person('left')]
    const task = await taskOf(me.id)
    const comment = await prisma.comment.create({ data: { taskId: task.id, authorId: me.id, content: 'The secret plan' } })
    await notify(me.id, task.id, { commentId: comment.id })
    await notify(left.id, task.id, { commentId: comment.id })

    const [mine] = await inbox.inboxWords(me.id, await rowsOf(me.id), ['Ana'])
    expect(mine.title).toBe('Comment from Ana')
    expect(mine.body).toContain('The secret plan')

    const [theirs] = await inbox.inboxWords(left.id, await rowsOf(left.id), ['Ana'])
    expect(theirs.title).toBe('Comment from Ana')
    expect(theirs.body).not.toContain('secret')
  })

  it('asks the question while the task waits on the reader, and reads as an assignment once it does not', async () => {
    const [me, asker] = [await person('asked'), await person('asker')]
    const attentionAt = new Date(Date.now() - 1000)
    const task = await taskOf(asker.id, { assigneeId: me.id, attentionReason: 'agent_question', attentionAt })
    await prisma.comment.create({ data: { taskId: task.id, authorId: asker.id, content: 'Blue or green?' } })
    await notify(me.id, task.id, { kind: 'assigned', actorId: asker.id })

    expect(await inbox.inboxWords(me.id, await rowsOf(me.id), ['Claude']))
      .toEqual([{ title: 'Claude is waiting on you', body: 'Blue or green?' }])

    await prisma.task.update({ where: { id: task.id }, data: { attentionReason: null, attentionAt: null } })
    const [after] = await inbox.inboxWords(me.id, await rowsOf(me.id), ['Claude'])
    expect(after.title).toBe('Assigned by Claude')
  })
})
