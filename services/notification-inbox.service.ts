/**
 * The notification inbox (ADEV-1695): what each row says, and clearing it everywhere.
 *
 * Clearing is "read", and it is one act wherever it happens: a row in the app, an OS notification
 * tapped or swiped away, "Mark all read". The person's other open apps hear it over SSE, and the
 * phones and Macs that can act on it get a silent push that takes the OS notification down.
 */
import { prisma } from '@/lib/prisma'
import { createLogger } from '@/lib/logger'
import { taskReadAccessWhere } from '@/lib/api-auth-middleware'
import { getVisiblePublicWhere } from '@/lib/public-list-org-access'
import { getUserNotificationTranslator } from '@/lib/i18n/user-locale'
import { notificationCopy, type NotificationWords } from '@/lib/notification-copy'
import type { NotificationKind } from '@/lib/notifications'
import { taskAttention } from '@/lib/task-attention'
import { broadcastToUsers } from '@/lib/sse-utils'

const log = createLogger('notification-inbox')

export interface InboxRow {
  kind: string
  taskId: string | null
  commentId: string | null
  actorId: string | null
  createdAt: Date
  task: {
    identifier: string | null
    title: string
    completed: boolean
    statusRole: string | null
    assigneeId: string | null
    attentionReason: string | null
    attentionAt: Date | null
  } | null
}

/** The row that put a task in front of this person, while it is still waiting on them. */
function isWaitingRow(userId: string, row: InboxRow): boolean {
  if (row.kind !== 'assigned' || !row.task || row.task.assigneeId !== userId) return false
  const attention = taskAttention(row.task)
  return Boolean(attention?.at && row.createdAt.getTime() >= new Date(attention.at).getTime())
}

/** What each row says, in the rows' order and the reader's language. `actorNames` is in that order too. */
export async function inboxWords(
  userId: string,
  rows: InboxRow[],
  actorNames: Array<string | null>,
): Promise<NotificationWords[]> {
  if (rows.length === 0) return []
  const waiting = rows.map(row => isWaitingRow(userId, row))
  const commentIds = rows.flatMap(row => row.commentId ?? [])
  const asked = rows.flatMap((row, i) =>
    waiting[i] && row.taskId && row.actorId ? [{ taskId: row.taskId, authorId: row.actorId }] : [])

  // Somebody who has left the task keeps the row, and reads no more of its comments.
  const readable = commentIds.length + asked.length > 0
    ? taskReadAccessWhere(userId, await getVisiblePublicWhere(userId))
    : null
  const [translators, comments, questions] = await Promise.all([
    getUserNotificationTranslator(prisma, userId),
    readable && commentIds.length > 0
      ? prisma.comment.findMany({ where: { id: { in: commentIds }, task: readable }, select: { id: true, content: true } })
      : [],
    readable && asked.length > 0
      ? prisma.comment.findMany({
          where: { OR: asked, systemEventType: null, task: readable },
          orderBy: { createdAt: 'desc' },
          distinct: ['taskId', 'authorId'],
          select: { taskId: true, authorId: true, content: true },
        })
      : [],
  ])
  const contentById = new Map(comments.map(comment => [comment.id, comment.content]))
  const questionBy = new Map(questions.map(question => [`${question.taskId}:${question.authorId}`, question.content]))

  return rows.map((row, i) => {
    const comment = waiting[i]
      ? questionBy.get(`${row.taskId}:${row.actorId}`)
      : row.commentId && contentById.get(row.commentId)
    return notificationCopy(translators, {
      kind: row.kind as NotificationKind,
      actorName: actorNames[i],
      task: row.task,
      waiting: waiting[i],
      comment: comment || null,
    })
  })
}

export type ClearTarget = { all: true } | { ids: string[]; taskIds: string[] }

/** What every other place showing these notifications is told. */
export interface ClearedNotifications {
  all: boolean
  /** Tasks with nothing unread left: an OS notification stands for its whole task. Empty with `all`. */
  taskIds: string[]
  unreadCount: number
}

/** Mark the caller's own notifications read, and take them down wherever else they show. */
export async function clearNotifications(userId: string, target: ClearTarget): Promise<number> {
  const all = 'all' in target
  // userId in the where is the authorization: whatever ids are sent, only the caller's rows match.
  const where = {
    userId,
    readAt: null,
    ...(all ? {} : { OR: [{ id: { in: target.ids } }, { taskId: { in: target.taskIds } }] }),
  }
  const touched = all
    ? []
    : await prisma.notification.findMany({ where, select: { taskId: true }, distinct: ['taskId'] })
  const { count } = await prisma.notification.updateMany({ where, data: { readAt: new Date() } })
  if (count === 0) return 0

  try {
    await announceCleared(userId, all, touched.flatMap(row => row.taskId ?? []))
  } catch (err) {
    // The rows are read; another device catches up when it next loads the list.
    log.error({ err }, 'Failed to announce cleared notifications')
  }
  return count
}

async function announceCleared(userId: string, all: boolean, touchedTaskIds: string[]): Promise<void> {
  const [left, unreadCount] = await Promise.all([
    touchedTaskIds.length > 0
      ? prisma.notification.findMany({
          where: { userId, readAt: null, taskId: { in: touchedTaskIds } },
          select: { taskId: true },
          distinct: ['taskId'],
        })
      : [],
    prisma.notification.count({ where: { userId, readAt: null } }),
  ])
  const unread = new Set(left.map(row => row.taskId))
  const cleared: ClearedNotifications = { all, taskIds: touchedTaskIds.filter(id => !unread.has(id)), unreadCount }

  const { PushNotificationService } = await import('@/lib/push-notification-service')
  await Promise.all([
    broadcastToUsers([userId], { type: 'notifications_updated', data: { cleared } }),
    new PushNotificationService().sendCleared(userId, cleared),
  ])
}
