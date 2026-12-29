/**
 * Notification inbox (task ab0572cb).
 *
 * GET  /api/v1/notifications?unread=1 — the caller's inbox + unread count
 * PUT  /api/v1/notifications — mark read: { ids?: string[], all?: boolean }
 *
 * Rows are created by fan-out from TaskEvent; this endpoint only reads and
 * acknowledges them.
 */

import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { withAuth } from '@/lib/api-auth-wrapper'
import { spokenAgentName } from '@/lib/astrid-agent/typing-indicator'
import { nameTaskAgents } from '@/lib/custom-agents/agent-names'
import { createLogger } from '@/lib/logger'

const log = createLogger('v1.notifications')

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_LIMIT = 100

interface NotificationRow {
  actorId: string | null
  task: { lists: Array<{ id: string }> } | null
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
    lists: row.task?.lists ?? [],
    creator: row.actorId ? byId.get(row.actorId) : undefined,
  })))
  return named.map(({ creator }) => {
    const name = creator?.isAIAgent ? spokenAgentName(creator.name) : creator?.name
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
            // `lists` only names the actor; it is not sent.
            select: { id: true, identifier: true, title: true, completed: true, lists: { select: { id: true } } },
          },
        },
      }),
      prisma.notification.count({ where: { userId: auth.userId, readAt: null } }),
    ])

    const actors = await actorsOf(rows)
    const notifications = rows.map(({ task, ...row }, i) => ({
      ...row,
      actor: actors[i],
      task: task && { id: task.id, identifier: task.identifier, title: task.title, completed: task.completed },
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
    const ids = Array.isArray(body.ids) ? body.ids.filter((id: unknown) => typeof id === 'string') : []

    if (!markAll && ids.length === 0) {
      return NextResponse.json({ error: 'Provide ids or all: true' }, { status: 400 })
    }

    try {
      // userId in the where clause is the authorization: a caller can only ever
      // mark their own notifications read, whatever ids they send.
      const result = await prisma.notification.updateMany({
        where: {
          userId: auth.userId,
          readAt: null,
          ...(markAll ? {} : { id: { in: ids } }),
        },
        data: { readAt: new Date() },
      })

      return NextResponse.json({ updated: result.count })
    } catch (error) {
      log.error({ err: error }, 'Failed to mark notifications read')
      return NextResponse.json({ error: 'Failed to update notifications' }, { status: 500 })
    }
  }
)
