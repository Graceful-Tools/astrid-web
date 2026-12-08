import { createHash } from 'node:crypto'
import type { ImportFormat, ImportRow } from './types'

/**
 * The idempotency key for one imported row (ADEV-715). Tasks.clientRequestId is
 * unique across the whole table and createTaskWithSideEffects returns the existing
 * task when it sees one, so the same file imported twice writes nothing the second
 * time. The user id is in the hash so two people importing one export do not
 * collide. Without a source id the key is title + due date, so two genuinely
 * identical rows in a CSV collapse to one; give the CSV an `id` column to keep both.
 */
export function importRequestId(userId: string, format: ImportFormat, row: ImportRow): string {
  const identity = row.externalId ? `id:${row.externalId}` : `row:${row.title}|${row.dueDate ?? ''}`
  const digest = createHash('sha256').update(`${userId}\n${format}\n${identity}`).digest('hex')
  return `import-${format}-${digest.slice(0, 40)}`
}
