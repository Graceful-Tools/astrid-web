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

import { OfflineTaskOperations, OfflineListOperations, OfflineSyncCursorOperations, type SyncCursor } from '@/lib/offline-db'
import { SYNC_CURSOR_MAX_AGE_MS } from '@/lib/sync-cursor-age'
import type { Task, TaskList } from '@/types/task'

/** How far a set of rows is synced: the time to ask for changes since, and when that was learned. */
export type SyncPoint = Pick<SyncCursor, 'cursor' | 'lastSync'>

/**
 * How far the rows on an open page are synced. The page keeps its own, because the cursor in
 * IndexedDB is the background sync's: that moves when the CACHE gets a change, and a page asking
 * from there never hears of it (ADEV-1602).
 */
export interface SyncPoints {
  task?: SyncPoint
  list?: SyncPoint
}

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
  /** How far the seeded rows are synced. */
  synced?: SyncPoints
}

/**
 * Read tasks and lists straight out of IndexedDB so the first paint needs no
 * network. Never throws: private browsing, quota errors and blocked upgrades
 * all resolve to an empty result, which the caller treats as a cold start.
 */
export async function seedFromCache(): Promise<SeededData> {
  try {
    // Before the rows: a sync that lands in between leaves these too old, which only re-reads a change.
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
      synced: { task, list },
    }
  } catch {
    return { tasks: [], lists: [], hasData: false }
  }
}

/**
 * Add `updatedSince` to a sync URL when the rows being refreshed have a sync point.
 *
 * Falls back to the full URL whenever there is none, or it is older than
 * SYNC_CURSOR_MAX_AGE_MS — fetching too much is a performance
 * problem, fetching too little is a correctness one. The age cap matters
 * because deletions arrive only as tombstones, which the nightly cron prunes
 * after DELETION_LOG_RETENTION_DAYS (AWTD-993): a delta from before that
 * window would leave deleted rows on screen for good. DataSyncManager has
 * always applied the same cap; this path did not.
 */
export function buildTaskSyncUrl(baseUrl: string, since?: SyncPoint): string {
  if (!since?.cursor) return baseUrl
  if (typeof since.lastSync !== 'number' || Date.now() - since.lastSync > SYNC_CURSOR_MAX_AGE_MS) {
    return baseUrl
  }
  const separator = baseUrl.includes('?') ? '&' : '?'
  return `${baseUrl}${separator}updatedSince=${encodeURIComponent(since.cursor)}`
}
