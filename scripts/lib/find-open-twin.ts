/**
 * ADEV-774: find an open task that is probably the same finding, before filing another.
 *
 * Two sessions diagnosed one red check within minutes and each filed a task (ADEV-767 and
 * ADEV-769) with the same fix. A match is an open task created in the last 24h that shares
 * enough of the hint's words (or any file path in it) with its title or description.
 */

export interface TwinCandidate {
  id: string
  identifier?: string | null
  title: string
  description?: string | null
  completed?: boolean
  createdAt?: string
}

const WINDOW_MS = 24 * 60 * 60 * 1000
const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'is', 'it', 'with', 'not', 'that'])

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9./_-]+/)
    .map(w => w.replace(/^[./_-]+|[./_-]+$/g, ''))
    .filter(w => w.length > 2 && !STOP.has(w))
}

export function findOpenTwins<T extends TwinCandidate>(
  tasks: T[],
  hint: string,
  options: { now?: number; windowMs?: number } = {},
): T[] {
  const now = options.now ?? Date.now()
  const windowMs = options.windowMs ?? WINDOW_MS
  const hintWords = [...new Set(words(hint))]
  if (hintWords.length === 0) return []
  const paths = hintWords.filter(w => w.includes('/') || /\.[a-z]{1,5}$/.test(w))
  // Half of the hint's words, at least two (one when the hint is one word).
  const needed = Math.min(hintWords.length, Math.max(2, Math.ceil(hintWords.length / 2)))

  return tasks.filter(task => {
    if (task.completed) return false
    const created = task.createdAt ? Date.parse(task.createdAt) : NaN
    if (!Number.isFinite(created) || now - created > windowMs) return false
    const haystack = `${task.title} ${task.description ?? ''}`.toLowerCase()
    if (paths.some(p => haystack.includes(p))) return true
    const have = new Set(words(haystack))
    return hintWords.filter(w => have.has(w)).length >= needed
  })
}
