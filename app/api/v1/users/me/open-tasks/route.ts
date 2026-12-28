/**
 * GET /api/v1/users/me/open-tasks — the caller's own open tasks across every list, in a short form
 * (ADEV-1364, lib/tasks/my-open-tasks.ts).
 *
 * Query: `timeZone` (IANA name; the caller's saved zone when absent), `limit` (tasks in each part,
 * 1-50, default 15), `listId` (only the caller's tasks in that list).
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { loadMyOpenTasks, MAX_OPEN_TASKS_LIMIT, personTimeZone } from '@/lib/tasks/my-open-tasks'
import { isKnownTimeZone } from '@/types/repeating'

export const GET = withAuth(
  { scopes: ['tasks:read'], tag: 'v1.users.me.open-tasks' },
  async (req, auth) => {
    const params = new URL(req.url).searchParams
    const timeZone = params.get('timeZone')
    if (timeZone && !isKnownTimeZone(timeZone)) {
      return NextResponse.json({ error: 'timeZone must be an IANA name such as America/New_York' }, { status: 400 })
    }
    const limit = params.has('limit') ? Number(params.get('limit')) : undefined
    if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= MAX_OPEN_TASKS_LIMIT)) {
      return NextResponse.json({ error: `limit must be 1 to ${MAX_OPEN_TASKS_LIMIT}` }, { status: 400 })
    }

    return NextResponse.json({
      ...(await loadMyOpenTasks({
        userId: auth.userId,
        timeZone: timeZone || (await personTimeZone(auth.userId)),
        limit,
        listId: params.get('listId'),
      })),
      meta: { apiVersion: 'v1' as const, authSource: auth.source },
    })
  }
)
