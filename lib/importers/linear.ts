import { parseCsvRecords } from './csv-parse'
import { parseDueDate, parsePriority, splitNames } from './parse-fields'
import type { ImportRow, ParseResult } from './types'

/**
 * Linear's CSV export (Settings → Workspace → Export CSV). Columns used: ID, Title,
 * Description, Status, Priority, Project, Labels, Assignee, Due Date, Completed,
 * Canceled. A task can sit in several lists, so the Project and every Label become a
 * list each; there is no label model to map them onto (Jon, ADEV-693).
 */

const DONE_STATUSES = new Set(['done', 'completed', 'canceled', 'cancelled', 'duplicate'])

export function parseLinearExport(text: string): ParseResult {
  const warnings: string[] = []
  const records = parseCsvRecords(text)
  if (records.length > 0 && !('title' in records[0])) {
    return { rows: [], warnings: ['This does not look like a Linear export: there is no "Title" column.'] }
  }

  const rows: ImportRow[] = []
  records.forEach((r, index) => {
    const line = index + 1
    if (!r.title) {
      warnings.push(`Row ${line}: skipped, no title.`)
      return
    }
    rows.push({
      line,
      externalId: r.id || null,
      title: r.title,
      description: r.description || null,
      priority: parsePriority(r.priority),
      dueDate: parseDueDate(r['due date']),
      // Canceled is closed too; Astrid has no separate canceled state on import.
      completed: DONE_STATUSES.has((r.status ?? '').toLowerCase()) || !!r.completed || !!r.canceled,
      assignee: r.assignee || null,
      lists: [...splitNames(r.project, /;/), ...splitNames(r.labels, /,/)].filter(
        (name, i, all) => all.findIndex(n => n.toLowerCase() === name.toLowerCase()) === i,
      ),
    })
  })
  return { rows, warnings }
}
