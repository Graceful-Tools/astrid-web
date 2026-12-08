import { parseGenericCsv } from './generic-csv'
import { parseLinearExport } from './linear'
import type { ImportFormat, ParseResult } from './types'

export * from './types'

export const MAX_IMPORT_ROWS = 2000

export function parseImport(format: ImportFormat, content: string): ParseResult {
  return format === 'linear' ? parseLinearExport(content) : parseGenericCsv(content)
}
