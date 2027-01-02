/**
 * `?include=commentStamp` on `GET /api/v1/tasks` (ADEV-1425): one short string per task that changes
 * when its comments do, so a poller re-reads a task's comments only when there is something new.
 *
 * A comment does not touch its task's `updatedAt`, so `updatedSince` cannot answer this. The stamp is
 * the comment count and the newest comment `updatedAt`: a new or edited comment moves the time, a
 * deleted one moves the count. It is opaque to a caller, which only compares it.
 */

import { createLogger } from '@/lib/logger'
import { getPrisma8 } from '@/lib/prisma8'

const log = createLogger('tasks.comment-stamp')

export function commentStamp(count: number, newest: Date | null | undefined): string {
  return `${count}:${newest?.getTime() ?? 0}`
}

/** A stamp for every task asked about, or null when they could not be read: unknown, never "unchanged". */
export async function loadCommentStamps(taskIds: readonly string[]): Promise<Map<string, string> | null> {
  if (taskIds.length === 0) return new Map()
  try {
    const db = await getPrisma8()
    const rows = await db.orm.public.Comment
      .where(comment => comment.taskId.in([...taskIds]))
      .groupBy('taskId')
      .aggregate(aggregate => ({ count: aggregate.count(), newest: aggregate.max('updatedAt') }))
    const stamps = new Map(taskIds.map(id => [id, commentStamp(0, null)]))
    for (const row of rows) stamps.set(row.taskId, commentStamp(row.count, row.newest))
    return stamps
  } catch (err) {
    log.error({ err }, 'Failed to read comment stamps')
    return null
  }
}
