import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1701: what pushes also shows in the bell, and the other way round. Real rows, because who is
 * told depends on what the access and dedupe queries match. Only delivery is replaced.
 */
const { push, broadcast } = vi.hoisted(() => ({
  push: {
    sendChatMentionNotification: vi.fn(async () => undefined),
    sendCommentNotification: vi.fn(async () => undefined),
    sendLocalizedNotification: vi.fn(async () => undefined),
    sendCleared: vi.fn(async () => undefined),
  },
  broadcast: vi.fn(async () => undefined),
}))
vi.mock('@/lib/push-notification-service', () => ({
  PushNotificationService: class {
    constructor() { Object.assign(this, push) }
  },
}))
vi.mock('@/lib/sse-utils', () => ({ broadcastToUsers: broadcast, sendEventToUser: vi.fn() }))

const prefix = runPrefix('samebell')
let prisma: PrismaClient

const person = (name: string) =>
  prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}@example.test`, name }) })
const pushOff = (userId: string) =>
  prisma.reminderSettings.create({ data: { userId, enablePushReminders: false } })
const listOf = (ownerId: string, memberIds: string[] = []) =>
  prisma.taskList.create({
    data: {
      name: `${prefix} Trip`, color: '#3b82f6', privacy: 'PRIVATE', ownerId,
      listMembers: { create: memberIds.map(userId => ({ userId, role: 'member' })) },
    },
  })
const rowsOf = (userId: string) => prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } })
const unreadOf = (userId: string) => prisma.notification.count({ where: { userId, readAt: null } })
const pushedTo = (send: { mock: { calls: unknown[][] } }) => send.mock.calls.map(([userId]) => userId)

beforeAll(async () => {
  prisma = await connectAppPrisma()
}, 60_000)
beforeEach(() => vi.clearAllMocks())
afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('a chat mention (ADEV-1701)', () => {
  const say = async (channelId: string, sender: { id: string; name: string | null; email: string | null }, content: string) => {
    const { dispatchChatMentions } = await import('@/lib/chat-mention-dispatch')
    const message = await prisma.chatMessage.create({ data: { channelId, authorId: sender.id, content } })
    await dispatchChatMentions({ content, channelId, messageId: message.id, sender: { ...sender, isAIAgent: false } })
    return message
  }
  const scene = async (name: string) => {
    const [me, ana] = [await person(`${name}-me`), await person(`${name}-ana`)]
    const list = await listOf(ana.id, [me.id])
    const channel = await prisma.chatChannel.create({ data: { listId: list.id, name: list.name } })
    return { me, ana, list, channel }
  }

  it('is kept in the bell, one row for each message, in the words of its push', async () => {
    const { me, ana, list, channel } = await scene('kept')
    const first = await say(channel.id, ana, `@[Me](${me.id}) lunch?`)
    await say(channel.id, ana, `@[Me](${me.id}) or dinner`)

    const rows = await rowsOf(me.id)
    expect(rows.map(row => [row.kind, row.taskId, row.actorId])).toEqual([['mentioned', null, ana.id], ['mentioned', null, ana.id]])
    expect(rows[0].chatMessageId).toBe(first.id)
    expect(pushedTo(push.sendChatMentionNotification)).toEqual([me.id, me.id])

    const { inboxWords, INBOX_CHAT_SELECT } = await import('@/services/notification-inbox.service')
    const [row] = await prisma.notification.findMany({
      where: { id: rows[0].id }, include: { task: true, chatMessage: { select: INBOX_CHAT_SELECT } },
    })
    const [words] = await inboxWords(me.id, [row], ['Ana'])
    expect(words).toEqual({ title: 'Ana mentioned you in chat', body: `"@Me lunch?" in ${list.name}` })
  })

  it('reaches nobody who cannot open that chat, and stops quoting it to somebody who left', async () => {
    const { me, ana, list, channel } = await scene('left')
    const stranger = await person('stranger')
    await say(channel.id, ana, `@[Me](${me.id}) @[S](${stranger.id}) the code is 1234`)
    expect(pushedTo(push.sendChatMentionNotification)).toEqual([me.id])
    expect(await rowsOf(stranger.id)).toEqual([])

    await prisma.listMember.deleteMany({ where: { listId: list.id, userId: me.id } })
    const { inboxWords, INBOX_CHAT_SELECT } = await import('@/services/notification-inbox.service')
    const rows = await prisma.notification.findMany({
      where: { userId: me.id }, include: { task: true, chatMessage: { select: INBOX_CHAT_SELECT } },
    })
    const [words] = await inboxWords(me.id, rows, ['Ana'])
    expect(words).toEqual({ title: 'Ana mentioned you in chat', body: list.name })
  })

  it('is cleared with its chat, on every device, and leaves tasks and other chats alone', async () => {
    const { clearNotifications } = await import('@/services/notification-inbox.service')
    const { me, ana, channel } = await scene('clear')
    const otherList = await listOf(ana.id, [me.id])
    const other = await prisma.chatChannel.create({ data: { listId: otherList.id } })
    const task = await prisma.task.create({ data: { title: `${prefix} task`, creatorId: me.id } })
    await say(channel.id, ana, `@[Me](${me.id}) one`)
    const second = await say(channel.id, ana, `@[Me](${me.id}) two`)
    await say(other.id, ana, `@[Me](${me.id}) elsewhere`)
    await prisma.notification.create({ data: { userId: me.id, taskId: task.id, kind: 'commented' } })

    // One of two: the chat still has something unread, so its OS notification stays.
    const secondRow = (await rowsOf(me.id)).find(row => row.chatMessageId === second.id)!
    await clearNotifications(me.id, { ids: [secondRow.id], taskIds: [], channelIds: [] })
    expect(push.sendCleared).toHaveBeenLastCalledWith(me.id, { all: false, taskIds: [], channelIds: [], unreadCount: 3 })

    expect(await clearNotifications(me.id, { ids: [], taskIds: [], channelIds: [channel.id] })).toBe(1)
    expect(push.sendCleared).toHaveBeenLastCalledWith(me.id, { all: false, taskIds: [], channelIds: [channel.id], unreadCount: 2 })
    expect(await unreadOf(me.id)).toBe(2)
  })

  it('goes when its message is deleted', async () => {
    const { me, ana, channel } = await scene('deleted')
    const message = await say(channel.id, ana, `@[Me](${me.id}) oops`)
    await prisma.chatMessage.delete({ where: { id: message.id } })
    expect(await rowsOf(me.id)).toEqual([])
  })
})

describe('being assigned a task (ADEV-1701)', () => {
  const assigned = (taskId: string, actorId: string, assigneeId: string, more = {}) => ({
    taskId, actorId, actorType: 'user' as const, editKey: `${taskId}:edit`,
    notifications: { kinds: ['assigned'], audience: { assigneeId, creatorId: actorId, commenterIds: [] }, ...more },
  })
  const scene = async (name: string) => {
    const [me, ana] = [await person(`${name}-me`), await person(`${name}-ana`)]
    const task = await prisma.task.create({ data: { title: `${prefix} Book trains`, creatorId: ana.id, assigneeId: me.id } })
    return { me, ana, task }
  }

  it('pushes once in the words of its row, however often the job runs', async () => {
    const { runTaskUpdatedJob } = await import('@/services/task-update-deferred-effects')
    const { me, ana, task } = await scene('assign')
    await runTaskUpdatedJob(assigned(task.id, ana.id, me.id))
    await runTaskUpdatedJob(assigned(task.id, ana.id, me.id))

    expect((await rowsOf(me.id)).map(row => row.kind)).toEqual(['assigned'])
    expect(pushedTo(push.sendLocalizedNotification)).toEqual([me.id])
    const { getUserNotificationTranslator } = await import('@/lib/i18n/user-locale')
    const { t, locale, bell } = await getUserNotificationTranslator(prisma, me.id)
    const build = push.sendLocalizedNotification.mock.calls[0] as unknown as [string, (...args: unknown[]) => unknown]
    expect(build[1](t, locale, bell)).toMatchObject({
      title: 'Assigned by assign-ana', body: `${prefix} Book trains`, data: { taskId: task.id, action: 'task_assigned' },
    })
  })

  it('does not push again for a hand-back, nor to somebody with push turned off', async () => {
    const { runTaskUpdatedJob } = await import('@/services/task-update-deferred-effects')
    const back = await scene('handback')
    await runTaskUpdatedJob(assigned(back.task.id, back.ana.id, back.me.id, { assigneePushed: true }))
    const off = await scene('off')
    await pushOff(off.me.id)
    await runTaskUpdatedJob(assigned(off.task.id, off.ana.id, off.me.id))

    expect(push.sendLocalizedNotification).not.toHaveBeenCalled()
    expect(await unreadOf(back.me.id)).toBe(1)
    expect(await unreadOf(off.me.id)).toBe(1)
  })

  it('counts a task created already assigned, but not an import or your own', async () => {
    const { createTaskWithSideEffects } = await import('@/services/task.service')
    const { drainJobs } = await import('@/lib/jobs/queue')
    const [me, ana] = [await person('create-me'), await person('create-ana')]
    const list = await listOf(ana.id, [me.id])
    const create = async (title: string, assigneeId: string, more = {}) => {
      const made = await createTaskWithSideEffects({
        input: { title: `${prefix} ${title}`, listIds: [list.id], assigneeId }, actorId: ana.id, ...more,
      })
      expect(made.ok).toBe(true)
    }
    await create('mine', me.id)
    await create('imported', me.id, { quietAssignee: true })
    await create('own', ana.id)
    await drainJobs()

    expect((await rowsOf(me.id)).map(row => row.kind)).toEqual(['assigned'])
    expect(await rowsOf(ana.id)).toEqual([])
    expect(pushedTo(push.sendLocalizedNotification)).toEqual([me.id])
  })
})

describe('a reply to your comment (ADEV-1701)', () => {
  const reply = async (name: string, more: { leave?: boolean; off?: boolean; assign?: boolean } = {}) => {
    const { dispatchPostCommentSideEffects } = await import('@/lib/comments/post-comment-side-effects')
    const [me, ana] = [await person(`${name}-me`), await person(`${name}-ana`)]
    const list = await listOf(ana.id, more.leave ? [] : [me.id])
    if (more.off) await pushOff(me.id)
    const task = await prisma.task.create({
      data: { title: `${prefix} task`, creatorId: ana.id, assigneeId: more.assign ? me.id : null, lists: { connect: { id: list.id } } },
    })
    const mine = await prisma.comment.create({ data: { taskId: task.id, authorId: me.id, content: 'Blue?' } })
    const theirs = await prisma.comment.create({
      data: { taskId: task.id, authorId: ana.id, content: 'Green', parentCommentId: mine.id },
    })
    await dispatchPostCommentSideEffects({
      comment: theirs,
      task: {
        id: task.id, title: task.title, creatorId: ana.id, assigneeId: task.assigneeId,
        assignee: more.assign ? { id: me.id, email: me.email, isAIAgent: false } : null, lists: [{ id: list.id }],
      },
      commenter: { id: ana.id, name: ana.name, email: ana.email, isAIAgent: false },
    })
    return me
  }

  it('pushes, once even when the task is also yours', async () => {
    const me = await reply('reply')
    expect(push.sendCommentNotification).toHaveBeenCalledExactlyOnceWith(me.id, expect.objectContaining({ kind: 'replied', content: 'Green' }))
    push.sendCommentNotification.mockClear()
    const assignee = await reply('reply-assignee', { assign: true })
    expect(pushedTo(push.sendCommentNotification)).toEqual([assignee.id])
  })

  it('pushes nothing to somebody who left the task or turned push off; the row stays', async () => {
    const left = await reply('reply-left', { leave: true })
    const off = await reply('reply-off', { off: true })
    expect(push.sendCommentNotification).not.toHaveBeenCalled()
    expect(await unreadOf(left.id)).toBe(1)
    expect(await unreadOf(off.id)).toBe(1)
  })
})
