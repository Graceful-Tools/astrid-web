import { NextRequest, NextResponse } from 'next/server'
import { getUnifiedSession } from '@/lib/session-utils'
import { parseLimit } from '@/lib/pagination'
import { createLogger } from '@/lib/logger'
import { upcomingReminders } from '@/lib/upcoming-reminders'

const log = createLogger('reminders.status')


// Force dynamic rendering for this route
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const session = await getUnifiedSession()

    if (!session?.user?.id) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      )
    }

    const { searchParams } = new URL(request.url)
    const type = searchParams.get('type') // Filter by reminder type
    const limit = parseLimit(searchParams.get('limit'), { fallback: 50, max: 100 })

    // Always the caller. A `userEmail` query parameter used to override this
    // "for debugging purposes", which let any authenticated user read any other
    // user's pending reminder queue — their task ids, titles and schedules.
    // Debugging someone else's reminders is what the scripts and an admin
    // session are for, not an unauthenticated-by-anything query parameter.
    // (Task 866a4891.)
    return NextResponse.json(await upcomingReminders({ userId: session.user.id, type, limit }))
  } catch (error) {
    log.error({ err: error }, 'Error fetching reminder status:')
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
