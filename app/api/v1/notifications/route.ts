/**
 * Notification inbox (task ab0572cb).
 *
 * GET  /api/v1/notifications?unread=1 — the caller's inbox + unread count
 * PUT  /api/v1/notifications — clear (mark read) on every device: { ids?, taskIds?, channelIds?, all? }
 *
 * Rows are created by fan-out from TaskEvent; this endpoint only reads and
 * acknowledges them.
 */

import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { withAuth } from '@/lib/api-auth-wrapper'
import { nameTaskAgents } from '@/lib/custom-agents/agent-names'
import { createLogger } from '@/lib/logger'
import { spokenActorName } from '@/lib/notification-actor'
import { countUnreadNotifications } from '@/lib/unread-notifications'
import { INBOX_CHAT_SELECT, clearNotifications, inboxWords } from '@/services/notification-inbox.service'

const log = createLogger('v1.notifications')

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_LIMIT = 100

const stringsIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []

interface NotificationRow {
  actorId: string | null
  task: { lists: Array<{ id: string }> } | null
  chatMessage?: { channel: { listId: string | null } } | null
}

/** The lists a row is seen through: its task's, or its chat's. */
function listsOf({ task, chatMessage }: NotificationRow): Array<{ id: string }> {
  if (task) return task.lists
  const listId = chatMessage?.channel.listId
  return listId ? [{ id: listId }] : []
}

/**
 * Who caused each row (ADEV-1433), in the rows' order: null when the account is gone or has no name.
 * `actorId` has no relation, so the users are read in one query. A personal agent is called what the
 * people on that task's lists call it (ADEV-1414), and a shared one by its spoken name, "Claude".
 */
async function actorsOf(rows: NotificationRow[]): Promise<Array<{ id: string; name: string } | null>> {
  const ids = [...new Set(rows.flatMap(row => row.actorId ?? []))]
  if (ids.length === 0) return rows.map(() => null)
  const users = await prisma.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, email: true, isAIAgent: true },
  })
  const byId = new Map(users.map(user => [user.id, user]))
  // nameTaskAgents names a task's people by its lists; the actor stands where a creator would.
  const named = await nameTaskAgents(rows.map(row => ({
    lists: listsOf(row),
    creator: row.actorId ? byId.get(row.actorId) : undefined,
  })))
  return named.map(({ creator }) => {
    const name = spokenActorName(creator)
    return creator && name ? { id: creator.id, name } : null
  })
}

export const GET = withAuth(
  { scopes: ['user:read'], tag: 'v1.notifications' },
  async (req, auth) => {
    const url = new URL(req.url)
    const unreadOnly = url.searchParams.get('unread') === '1'
    const limit = Math.min(
      Math.max(parseInt(url.searchParams.get('limit') || '50', 10) || 50, 1),
      MAX_LIMIT
    )

    // Scoped to the caller by userId — a notification belongs to exactly one
    // person, so there is no cross-user read path to get wrong here.
    const where = { userId: auth.userId, ...(unreadOnly ? { readAt: null } : {}) }

    const [rows, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
        include: {
          task: {
            // `lists` only names the actor, and the last line only words the row; neither is sent.
            select: {
              id: true, identifier: true, title: true, completed: true, lists: { select: { id: true } },
              statusRole: true, assigneeId: true, attentionReason: true, attentionAt: true,
            },
          },
          chatMessage: { select: INBOX_CHAT_SELECT },
        },
      }),
      countUnreadNotifications(auth.userId),
    ])

    const actors = await actorsOf(rows)
    const words = await inboxWords(auth.userId, rows, actors.map(actor => actor?.name ?? null))
    const notifications = rows.map(({ task, chatMessage, chatMessageId: _chatMessageId, ...row }, i) => ({
      ...row,
      ...words[i],
      actor: actors[i],
      task: task && { id: task.id, identifier: task.identifier, title: task.title, completed: task.completed },
      chat: chatMessage
        ? { channelId: chatMessage.channelId, messageId: chatMessage.id, listId: chatMessage.channel.listId }
        : null,
    }))

    return NextResponse.json({
      notifications,
      unreadCount,
      meta: { apiVersion: 'v1', authSource: auth.source },
    })
  }
)

export const PUT = withAuth(
  { scopes: ['user:write'], tag: 'v1.notifications' },
  async (req, auth) => {
    const body = await req.json().catch(() => ({}))
    const markAll = body.all === true
    const ids = stringsIn(body.ids)
    const taskIds = stringsIn(body.taskIds)
    const channelIds = stringsIn(body.channelIds)

    if (!markAll && ids.length + taskIds.length + channelIds.length === 0) {
      return NextResponse.json({ error: 'Provide ids, taskIds, channelIds or all: true' }, { status: 400 })
    }

    try {
      const updated = await clearNotifications(auth.userId, markAll ? { all: true } : { ids, taskIds, channelIds })
      return NextResponse.json({ updated })
    } catch (error) {
      log.error({ err: error }, 'Failed to mark notifications read')
      return NextResponse.json({ error: 'Failed to update notifications' }, { status: 500 })
    }
  }
)
