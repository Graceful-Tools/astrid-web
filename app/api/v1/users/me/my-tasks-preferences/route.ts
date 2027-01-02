/**
 * GET/PATCH /api/v1/users/me/my-tasks-preferences
 *
 * The "My Tasks" filter/sort preferences. Sync state lives in user.
 * myTasksPreferences as a JSON-stringified blob; we parse on read,
 * stringify on write. Mirrors GET/PATCH /api/v1/users/me/my-tasks-preferences.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { prisma } from '@/lib/prisma'
import { createLogger } from '@/lib/logger'
import {
  MY_TASKS_COMPLETION_VALUES,
  MY_TASKS_DEFAULTS,
  MY_TASKS_DUE_DATE_VALUES,
  MY_TASKS_INCLUDE_ASSIGNED_VALUES,
  RETIRED_MY_TASKS_DUE_DATE_VALUES,
  RETIRED_MY_TASKS_SORT_VALUES,
  normalizeMyTasksPreferences,
  MY_TASKS_SORT_VALUES,
  MY_TASKS_TEXT_FILTERS,
  type MyTasksPreferences,
} from '@/lib/my-tasks-preferences'

const log = createLogger('v1.users.me.my-tasks-preferences')

export type { MyTasksPreferences }

const DEFAULTS = MY_TASKS_DEFAULTS

export const GET = withAuth(
  { scopes: ['user:read'], tag: 'v1.users.me.my-tasks-preferences' },
  async (_req, auth) => {
    try {
      const user = await prisma.user.findUnique({
        where: { id: auth.userId },
        select: { myTasksPreferences: true },
      })
      if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

      const preferences: MyTasksPreferences = user.myTasksPreferences
        ? normalizeMyTasksPreferences(JSON.parse(user.myTasksPreferences))
        : DEFAULTS
      return NextResponse.json({
        ...preferences,
        meta: { apiVersion: 'v1' as const, authSource: auth.source },
      })
    } catch (error) {
      log.error({ err: error }, 'Error fetching my-tasks preferences')
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
)

// Retired values are accepted and rewritten, so a tab opened before AWTD-1583 is not refused.
const VALID_DUE_DATE = [...MY_TASKS_DUE_DATE_VALUES, ...RETIRED_MY_TASKS_DUE_DATE_VALUES]
const VALID_COMPLETION = MY_TASKS_COMPLETION_VALUES
const VALID_SORT = [...MY_TASKS_SORT_VALUES, ...RETIRED_MY_TASKS_SORT_VALUES]

export const PATCH = withAuth(
  { scopes: ['user:write'], tag: 'v1.users.me.my-tasks-preferences' },
  async (req, auth) => {
    try {
      const data: MyTasksPreferences = await req.json()

      if (data.filterPriority && !Array.isArray(data.filterPriority)) {
        return NextResponse.json({ error: 'filterPriority must be an array' }, { status: 400 })
      }
      if (data.filterAssignee && !Array.isArray(data.filterAssignee)) {
        return NextResponse.json({ error: 'filterAssignee must be an array' }, { status: 400 })
      }
      if (data.filterDueDate && !VALID_DUE_DATE.includes(data.filterDueDate)) {
        return NextResponse.json({ error: 'Invalid filterDueDate value' }, { status: 400 })
      }
      if (data.filterCompletion && !VALID_COMPLETION.includes(data.filterCompletion)) {
        return NextResponse.json({ error: 'Invalid filterCompletion value' }, { status: 400 })
      }
      if (data.sortBy && !VALID_SORT.includes(data.sortBy)) {
        return NextResponse.json({ error: 'Invalid sortBy value' }, { status: 400 })
      }
      if (data.includeAssigned !== undefined && !MY_TASKS_INCLUDE_ASSIGNED_VALUES.includes(data.includeAssigned)) {
        return NextResponse.json({ error: 'Invalid includeAssigned value' }, { status: 400 })
      }
      const notText = MY_TASKS_TEXT_FILTERS.find(field => data[field] != null && typeof data[field] !== 'string')
      if (notText) {
        return NextResponse.json({ error: `${notText} must be a string` }, { status: 400 })
      }

      const current = await prisma.user.findUnique({
        where: { id: auth.userId },
        select: { myTasksPreferences: true },
      })
      const currentPrefs: MyTasksPreferences = current?.myTasksPreferences
        ? JSON.parse(current.myTasksPreferences)
        : {}
      const updated: MyTasksPreferences = normalizeMyTasksPreferences({ ...currentPrefs, ...data })

      const result = await prisma.user.update({
        where: { id: auth.userId },
        data: { myTasksPreferences: JSON.stringify(updated) },
        select: { myTasksPreferences: true },
      })

      try {
        const { broadcastToUsers } = await import('@/lib/sse-utils')
        broadcastToUsers([auth.userId], {
          type: 'my_tasks_preferences_updated',
          timestamp: new Date().toISOString(),
          data: updated,
        })
      } catch (sseError) {
        log.error({ err: sseError }, 'Failed to send SSE notification')
      }

      const parsed = result.myTasksPreferences ? JSON.parse(result.myTasksPreferences) : updated
      return NextResponse.json({
        ...parsed,
        meta: { apiVersion: 'v1' as const, authSource: auth.source },
      })
    } catch (error) {
      log.error({ err: error }, 'Error updating my-tasks preferences')
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
)
