/**
 * Reminders API v1
 *
 * GET /api/v1/reminders - List the authenticated user's pending reminders
 *
 * Mirrors GET /api/reminders/status (legacy) — same response keys plus a
 * `meta` envelope. iOS migration: change the path + auth header; the
 * decoder is unchanged for the data fields. The `userEmail` debugging
 * query param from legacy is intentionally NOT carried over (it required
 * cross-user lookup which is OAuth-incompatible).
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { getDeprecationWarning } from '@/lib/api-auth-middleware'
import { createLogger } from '@/lib/logger'
import { parseLimit } from '@/lib/pagination'
import { upcomingReminders } from '@/lib/upcoming-reminders'

const log = createLogger('v1.reminders')

export const dynamic = 'force-dynamic'

export const GET = withAuth(
  { scopes: ['user:read'], tag: 'v1.reminders' },
  async (req, auth) => {
    try {
      const { searchParams } = new URL(req.url)
      const type = searchParams.get('type')
      const limit = parseLimit(searchParams.get('limit'), { fallback: 50, max: 100 })

      const upcoming = await upcomingReminders({ userId: auth.userId, type, limit })

      const headers: Record<string, string> = {}
      const deprecationWarning = getDeprecationWarning(auth)
      if (deprecationWarning) headers['X-Deprecation-Warning'] = deprecationWarning

      return NextResponse.json(
        {
          ...upcoming,
          meta: {
            apiVersion: 'v1' as const,
            authSource: auth.source,
          },
        },
        { headers }
      )
    } catch (error) {
      log.error({ err: error }, 'Error fetching reminders')
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
)
