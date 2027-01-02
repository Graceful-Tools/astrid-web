/** What every importer produces, whatever the source (ADEV-715). */

export const IMPORT_FORMATS = ['linear', 'csv'] as const
export type ImportFormat = (typeof IMPORT_FORMATS)[number]

export function isImportFormat(value: unknown): value is ImportFormat {
  return typeof value === 'string' && (IMPORT_FORMATS as readonly string[]).includes(value)
}

export interface ImportRow {
  /** 1-based data row, for warnings a person can find in their file. */
  line: number
  /** The source system's id (Linear `ID`), the stablest dedup key there is. */
  externalId: string | null
  title: string
  description: string | null
  /** 0–3, lib/task-priority.ts. */
  priority: number
  dueDate: string | null
  completed: boolean
  /** Email or name as written in the file; resolved against list members later. */
  assignee: string | null
  /** Names of the lists the task belongs in (Linear project + labels, or the CSV list column). */
  lists: string[]
}

export interface ParseResult {
  rows: ImportRow[]
  warnings: string[]
}

/** How many of the new tasks a preview names, so a person can see the file was read right. */
export const IMPORT_SAMPLE_SIZE = 5

/** What `POST /api/v1/import/tasks` answers, and the Import screen draws (ADEV-1733). */
export interface ImportPlan {
  format: ImportFormat
  total: number
  /** Rows whose idempotency key already belongs to a task: a re-run writes nothing for them. */
  alreadyImported: number
  toCreate: number
  /** The first few tasks that would be created, in file order. */
  sampleTitles: string[]
  listsToCreate: string[]
  listsExisting: string[]
  unmatchedAssignees: string[]
  warnings: string[]
}

export interface ImportCommitResult extends ImportPlan {
  created: number
  failed: Array<{ line: number; error: string }>
}
