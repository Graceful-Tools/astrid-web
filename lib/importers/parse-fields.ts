/** Field-level readers shared by the Linear and generic CSV importers (ADEV-715). */

const WORD_PRIORITY: Record<string, number> = {
  urgent: 3,
  high: 2,
  medium: 1,
  low: 0,
  none: 0,
  'no priority': 0,
}

/** "Urgent"/"High"/… or a bare 0–3 → Astrid's 0–3. Anything else is no priority. */
export function parsePriority(raw: string | undefined): number {
  const value = (raw ?? '').trim().toLowerCase()
  if (value in WORD_PRIORITY) return WORD_PRIORITY[value]
  if (/^[0-3]$/.test(value)) return Number(value)
  return 0
}

/** A date or datetime as an ISO string, or null when it does not parse. */
export function parseDueDate(raw: string | undefined): string | null {
  const value = (raw ?? '').trim()
  if (!value) return null
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00.000Z`) : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

/** Is this a day rather than a moment? All-day dates are stored at UTC midnight (lib/date-comparison.ts). */
export function isWholeDay(iso: string | null): boolean {
  return iso !== null && iso.endsWith('T00:00:00.000Z')
}

const TRUE_WORDS = new Set(['true', 'yes', 'y', '1', 'done', 'completed', 'complete', 'x'])

export function parseBoolean(raw: string | undefined): boolean {
  return TRUE_WORDS.has((raw ?? '').trim().toLowerCase())
}

/** "a; b | c" → ["a","b","c"], de-duplicated case-insensitively, order kept. */
export function splitNames(raw: string | undefined, separators = /[;|]/): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of (raw ?? '').split(separators)) {
    const name = part.trim()
    if (name && !seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase())
      out.push(name)
    }
  }
  return out
}
