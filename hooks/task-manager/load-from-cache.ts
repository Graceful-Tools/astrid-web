/**
 * Read side of the offline cache for the task list view.
 *
 * The app already had a Dexie/IndexedDB layer and a DataSyncManager doing
 * proper delta sync, but the render path never consulted either: loadData
 * issued four unconditional full fetches and gated the UI on them, so every
 * visit re-downloaded everything (~1.9 MB of tasks, measured in production).
 * The cache was write-only.
 *
 * These helpers are the missing read path. They are deliberately total — a
 * cache miss or an unavailable IndexedDB degrades to the old network-only
 * behaviour rather than breaking the page.
 */

import { OfflineTaskOperations, OfflineListOperations, OfflineSyncCursorOperations } from '@/lib/offline-db'
import type { SyncCursor } from '@/lib/offline-db/types'
import { SYNC_CURSOR_MAX_AGE_MS } from '@/lib/sync-cursor-age'
import type { Task, TaskList } from '@/types/task'

export interface SeededData {
  tasks: Task[]
  lists: TaskList[]
  /** True when the cache had something worth painting. */
  hasData: boolean
  /**
   * True when the cache can say what this account's tasks are, "none" included: it holds some, or
   * a task sync has finished. Lists alone do not say it, their sync can work while tasks' fails
   * (ADEV-1328).
   */
  tasksKnown?: boolean
  /** How far the rows above are synced. The next delta is asked from here (ADEV-1601). */
  cursors?: SeededCursors
}

export type SeededCursors = Partial<Record<'task' | 'list', SyncCursor>>

/**
 * Read tasks and lists straight out of IndexedDB so the first paint needs no
 * network. Never throws: private browsing, quota errors and blocked upgrades
 * all resolve to an empty result, which the caller treats as a cold start.
 *
 * The cursors are read BEFORE the rows. DataSyncManager fills this cache in the background and
 * writes its cursor last, so a cursor read after the rows could be newer than them: the delta it
 * asked for left out everything the rows lacked, and every list looked empty (ADEV-1601). Read
 * first, a cursor is at worst older, and the delta repeats a few rows.
 */
export async function seedFromCache(): Promise<SeededData> {
  try {
    const [task, list] = await Promise.all([
      OfflineSyncCursorOperations.getCursor('task').catch(() => undefined),
      OfflineSyncCursorOperations.getCursor('list').catch(() => undefined),
    ])
    const [tasks, lists] = await Promise.all([
      OfflineTaskOperations.getTasks(),
      OfflineListOperations.getLists(),
    ])
    const safeTasks = Array.isArray(tasks) ? tasks : []
    const safeLists = Array.isArray(lists) ? lists : []
    return {
      tasks: safeTasks,
      lists: safeLists,
      hasData: safeTasks.length > 0 || safeLists.length > 0,
      tasksKnown: safeTasks.length > 0 || Boolean(task),
      cursors: { task, list },
    }
  } catch {
    // Nothing was read, so nothing is synced: the next fetch must be a full one.
    return { tasks: [], lists: [], hasData: false, cursors: {} }
  }
}

/**
 * Add `updatedSince` to a sync URL when a cursor is on file.
 *
 * NOT yet used by loadData, deliberately: neither /api/tasks nor
 * DataSyncManager reports deletions on the incremental path (deletedIds is
 * always []), so merging a delta into rendered state would leave deleted tasks
 * on screen until the next full sync. DataSyncManager uses this shape for its
 * own IndexedDB refresh, where a stale row is harmless because the next full
 * sync overwrites it. Wire this into loadData once the API reports deletions.
 *
 * Falls back to the full URL whenever the cursor is missing, unreadable, or
 * older than SYNC_CURSOR_MAX_AGE_MS — fetching too much is a performance
 * problem, fetching too little is a correctness one. The age cap matters
 * because deletions arrive only as tombstones, which the nightly cron prunes
 * after DELETION_LOG_RETENTION_DAYS (AWTD-993): a delta from before that
 * window would leave deleted rows on screen for good. DataSyncManager has
 * always applied the same cap; this path did not.
 *
 * Pass the `cursors` that came with the rows on screen; a cursor read here may be newer than them.
 */
export async function buildTaskSyncUrl(
  baseUrl: string,
  entity: 'task' | 'list' = 'task',
  cursors?: SeededCursors,
): Promise<string> {
  try {
    const cursor = cursors ? cursors[entity] : await OfflineSyncCursorOperations.getCursor(entity)
    if (!cursor?.cursor) return baseUrl
    if (typeof cursor.lastSync !== 'number' || Date.now() - cursor.lastSync > SYNC_CURSOR_MAX_AGE_MS) {
      return baseUrl
    }
    const separator = baseUrl.includes('?') ? '&' : '?'
    return `${baseUrl}${separator}updatedSince=${encodeURIComponent(cursor.cursor)}`
  } catch {
    return baseUrl
  }
}
