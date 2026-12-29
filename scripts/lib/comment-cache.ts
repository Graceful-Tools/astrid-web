/**
 * Comments already read, reused until the board says they changed (ADEV-1425).
 *
 * The ship bot asks about every Doing and Testing task's comments several times a pass, and one job
 * makes many passes. Each board read carries a `commentStamp` per task (lib/tasks/comment-stamp.ts);
 * the same stamp means the same comments. A task with no stamp is always read live, so an older
 * server, or a failed stamp query, costs requests and never freshness.
 *
 * The stamp is taken BEFORE the comments are read. A comment that lands in between is in the cached
 * copy under the older stamp, and the next board read's stamp differs, so it is read again.
 *
 * With a file, the cache lasts across the passes of one CI job. It holds comments, never a token.
 */

import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'

export interface StampedTask {
  id: string
  commentStamp?: string | null
}

interface Entry {
  stamp: string
  comments: unknown[]
}

export class CommentCache {
  private readonly entries = new Map<string, Entry>()
  private readonly used = new Set<string>()

  constructor(private readonly file: string | null = null) {
    if (!file || !existsSync(file)) return
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Entry>
      for (const [id, entry] of Object.entries(saved)) {
        if (typeof entry?.stamp === 'string' && Array.isArray(entry.comments)) this.entries.set(id, entry)
      }
    } catch {
      // Unreadable: start empty and read live.
    }
  }

  /** The task's comments; `load` answers null when they could not be read, which is never kept. */
  async read<T>(task: StampedTask, load: () => Promise<T[] | null>): Promise<T[] | null> {
    const stamp = task.commentStamp
    if (!stamp) return load()
    this.used.add(task.id)
    const known = this.entries.get(task.id)
    if (known?.stamp === stamp) return known.comments as T[]
    const comments = await load()
    if (comments) this.entries.set(task.id, { stamp, comments })
    return comments
  }

  /** Keep what this pass asked about for the next one. Best effort: without it the next pass reads live. */
  save(): void {
    if (!this.file) return
    try {
      const kept = [...this.entries].filter(([id]) => this.used.has(id))
      writeFileSync(this.file, JSON.stringify(Object.fromEntries(kept)), { mode: 0o600 })
    } catch {
      // Nothing to do.
    }
  }
}

/** The runner's temp directory: private to the job, and in no artifact. Null anywhere else. */
export function jobCommentCacheFile(env: Record<string, string | undefined> = process.env): string | null {
  return env.GITHUB_ACTIONS === 'true' && env.RUNNER_TEMP ? join(env.RUNNER_TEMP, 'astrid-comment-cache.json') : null
}
