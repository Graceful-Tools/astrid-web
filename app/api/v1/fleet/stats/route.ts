/**
 * Fleet stats API v1 (ADEV-451)
 *
 * GET /api/v1/fleet/stats?listId=<board id>
 *
 * Per board, over the last 7 and 30 days: median and p90 time from Ready to claim, median and
 * p90 time in Doing, the share of samples where Ready had work and nothing alive in Doing, and
 * completions per worker. Counts and ids only. Anyone who can view the list may read it.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { loadFleetReport } from '@/services/fleet-stats.service'

export const GET = withAuth(
  { scopes: ['lists:read'], tag: 'v1.fleet.stats' },
  async (req, auth) => {
    const listId = new URL(req.url).searchParams.get('listId')
    if (!listId) return NextResponse.json({ error: 'listId is required' }, { status: 400 })

    const report = await loadFleetReport(listId, auth.userId)
    // A list the caller cannot see answers exactly like one that does not exist.
    if (!report) return NextResponse.json({ error: 'List not found' }, { status: 404 })
    return NextResponse.json({ fleet: report })
  },
)
