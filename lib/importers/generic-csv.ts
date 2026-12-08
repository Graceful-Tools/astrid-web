import { parseCsvRecords } from './csv-parse'
import { parseBoolean, parseDueDate, parsePriority, splitNames } from './parse-fields'
import type { ImportRow, ParseResult } from './types'

/**
 * A plain CSV. Header names are matched case-insensitively and several spellings are
 * accepted, so a spreadsheet someone built by hand mostly just works. Only a title
 * column is required.
 */

function pick(record: Record<string, string>, names: string[]): string {
  for (const name of names) if (record[name]) return record[name]
  return ''
}

export function parseGenericCsv(text: string): ParseResult {
  const warnings: string[] = []
  const records = parseCsvRecords(text)
  if (records.length > 0 && !['title', 'name', 'task'].some(k => k in records[0])) {
    return { rows: [], warnings: ['The CSV needs a "title" column (or "name" / "task").'] }
  }

  const rows: ImportRow[] = []
  records.forEach((r, index) => {
    const line = index + 1
    const title = pick(r, ['title', 'name', 'task'])
    if (!title) {
      warnings.push(`Row ${line}: skipped, no title.`)
      return
    }
    const dueRaw = pick(r, ['due date', 'due', 'due_date', 'duedate'])
    const dueDate = parseDueDate(dueRaw)
    if (dueRaw && !dueDate) warnings.push(`Row ${line}: due date "${dueRaw}" was not understood and was left empty.`)
    rows.push({
      line,
      externalId: pick(r, ['id', 'external id', 'external_id']) || null,
      title,
      description: pick(r, ['description', 'notes', 'details']) || null,
      priority: parsePriority(pick(r, ['priority'])),
      dueDate,
      completed: parseBoolean(pick(r, ['completed', 'done', 'status'])),
      assignee: pick(r, ['assignee', 'assignee email', 'assigned to']) || null,
      lists: splitNames(pick(r, ['lists', 'list', 'labels', 'project'])),
    })
  })
  return { rows, warnings }
}
