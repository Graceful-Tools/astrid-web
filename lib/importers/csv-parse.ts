/**
 * The one CSV reader (ADEV-715). lib/csv.ts writes; this reads, so the importer
 * and the export agree on quoting: a cell with a comma, quote or line break is
 * wrapped in quotes and an inner quote is doubled (RFC 4180).
 */

/** Rows of cells. A leading BOM is dropped; blank lines are skipped. */
export function parseCsv(text: string): string[][] {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false

  const endCell = () => {
    row.push(cell)
    cell = ''
  }
  const endRow = () => {
    endCell()
    if (row.some(c => c.trim() !== '')) rows.push(row)
    row = []
  }

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"'
          i++
        } else quoted = false
      } else cell += ch
    } else if (ch === '"' && cell === '') quoted = true
    else if (ch === ',') endCell()
    else if (ch === '\n') endRow()
    else if (ch === '\r') {
      if (input[i + 1] === '\n') i++
      endRow()
    } else cell += ch
  }
  if (cell !== '' || row.length > 0) endRow()
  return rows
}

/** Header-keyed records. Header names are lower-cased and trimmed. */
export function parseCsvRecords(text: string): Record<string, string>[] {
  const [header, ...body] = parseCsv(text)
  if (!header) return []
  const keys = header.map(h => h.trim().toLowerCase())
  return body.map(cells => {
    const record: Record<string, string> = {}
    keys.forEach((key, i) => {
      if (key) record[key] = (cells[i] ?? '').trim()
    })
    return record
  })
}
