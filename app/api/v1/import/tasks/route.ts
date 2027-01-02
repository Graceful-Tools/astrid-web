/**
 * Import tasks (ADEV-715)
 *
 * POST /api/v1/import/tasks
 *
 * Body: { format: 'linear' | 'csv', content: string, dryRun?: boolean }
 *
 * `dryRun` defaults to TRUE: a call that forgets it writes nothing and returns the
 * preview (counts, lists that would be created, assignees that did not match,
 * rows a previous import already brought in). Send `dryRun: false` to write.
 * Re-running the same file is safe; see lib/importers/dedup.ts.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { IMPORT_FORMATS, isImportFormat } from '@/lib/importers'
import { AnalyticsEventType, trackEventFromRequest } from '@/lib/analytics-events'
import { commitImport, previewImport } from '@/services/task-import'

/** Rows are created one at a time and a file may hold 2000. vercel.json names this route too. */
export const maxDuration = 300

export const POST = withAuth(
  { scopes: ['tasks:write', 'lists:write'], tag: 'v1.import.tasks' },
  async (req, auth) => {
    const body = (await req.json().catch(() => null)) as { format?: unknown; content?: unknown; dryRun?: unknown } | null

    if (!body || !isImportFormat(body.format)) {
      return NextResponse.json({ error: `format must be one of: ${IMPORT_FORMATS.join(', ')}` }, { status: 400 })
    }
    if (typeof body.content !== 'string' || body.content.trim() === '') {
      return NextResponse.json({ error: 'content is required and must be the file text' }, { status: 400 })
    }

    if (body.dryRun === false) {
      const outcome = await commitImport(auth.userId, body.format, body.content)
      if (!outcome.ok) return NextResponse.json({ error: outcome.error }, { status: outcome.status })
      const { total, created, failed } = outcome.result
      // Whether people finish an import decides if the screen stays (ADEV-1733). Counts only.
      await trackEventFromRequest(req, auth.userId, AnalyticsEventType.TASKS_IMPORTED, {
        format: body.format,
        total,
        created,
        failed: failed.length,
      })
      return NextResponse.json({ dryRun: false, ...outcome.result })
    }

    const outcome = await previewImport(auth.userId, body.format, body.content)
    if (!outcome.ok) return NextResponse.json({ error: outcome.error }, { status: outcome.status })
    return NextResponse.json({ dryRun: true, ...outcome.plan })
  },
)
