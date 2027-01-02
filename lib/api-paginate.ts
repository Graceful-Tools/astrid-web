/**
 * Reading a whole v1 collection, one page at a time. (Task 641a7615, decision 1B)
 *
 * `/api/v1/tasks` caps a page at `limit` (100 by default, 1000 max). Reading it
 * without paging would cap the user at that many tasks — no error, no empty
 * state, just rows that are not there. That reads as data loss, not as a bug,
 * which is why it is worth a helper rather than a loop at each call site.
 *
 * Pages are followed by the server's `nextCursor`, never by `offset` (ADEV-1610).
 * An offset counts positions, so a task added between two pages made a row come
 * back twice, and one deleted made the walk skip a row. A cursor names the last
 * row read, so neither moves the rest. A row EDITED during the walk is sent again
 * with its new state: one row is kept per id, the later one.
 *
 * Everything else here is about not stopping early and not never stopping:
 *
 * - no `nextCursor` ends the walk: the last page, or an endpoint that does not
 *   page (`/api/v1/lists`)
 * - a full page with more rows counted but no `nextCursor` is an endpoint that
 *   caps without cursors: `truncated`, so the caller never takes it for everything
 * - `maxPages` is a hard backstop, and hitting it sets `truncated` too
 * - a failed page throws rather than returning a partial list that looks whole
 */

import { newestFirst } from '@/lib/task-sort'
import type { Task } from '@/types/task'

export interface FetchAllPagesOptions {
  /** Rows per request. Defaults to the v1 maximum so most calls take one trip. */
  pageSize?: number
  /** Backstop against a server that never reports completion. */
  maxPages?: number
  /** Injectable for tests. */
  fetchImpl?: typeof fetch
  /** Extra top-level array to concatenate across pages, e.g. `deletedIds`. */
  alsoCollect?: string
  /** Passed through to fetch — callers generally need `credentials: 'include'`. */
  init?: RequestInit
}

export interface FetchAllPagesResult<T> {
  items: T[]
  /** True when the walk ended before it had every row the server counted. */
  truncated: boolean
  /** Concatenation of `alsoCollect` across pages, when requested. */
  collected: unknown[]
  /** The first page's `serverTime`: a change made after it may be missing from `items`. */
  serverTime?: string
}

/**
 * The read that fills the app's tasks. With `assignedBy`, so My Tasks knows what others gave you
 * (ADEV-1741). One address, so the two syncs that read it share one download.
 */
export const TASK_SYNC_URL = '/api/v1/tasks?include=assignedBy'

/** v1 accepts up to 1000; asking for the max keeps most collections to one trip. */
const DEFAULT_PAGE_SIZE = 1000
const DEFAULT_MAX_PAGES = 50

/**
 * Walks already on the wire, by request. On load, DataSyncManager's full sync and the task
 * manager's reconcile both read `/api/v1/tasks` end to end, so a 6,000-task account downloaded
 * every page twice (ADEV-863). A second identical walk started while the first is in flight
 * shares it. Only the default `fetch` shares: an injected `fetchImpl` is a test's own. `init` is
 * not part of the key: both callers are same-origin reads that differ only in spelling out
 * `credentials: 'include'`.
 */
const inFlightWalks = new Map<string, Promise<FetchAllPagesResult<unknown>>>()

export function fetchAllPages<T = unknown>(
  url: string,
  itemsKey: string,
  options: FetchAllPagesOptions = {},
): Promise<FetchAllPagesResult<T>> {
  if (options.fetchImpl) return walkPages<T>(url, itemsKey, options)

  const key = JSON.stringify([url, itemsKey, options.pageSize, options.maxPages, options.alsoCollect])
  let walk = inFlightWalks.get(key) as Promise<FetchAllPagesResult<T>> | undefined
  if (!walk) {
    walk = walkPages<T>(url, itemsKey, options)
    inFlightWalks.set(key, walk)
    const release = () => { inFlightWalks.delete(key) }
    walk.then(release, release)
  }
  // Each caller gets its own arrays: they filter and merge, and must not see each other's edits.
  return walk.then(r => ({ ...r, items: [...r.items], collected: [...r.collected] }))
}

/**
 * Every task `url` answers with, in the order `/api/v1/tasks` gives without a cursor: open first,
 * then priority, then newest. The walk itself comes oldest edit first, and the list sorts leave
 * ties in the order they are given (undated tasks under "priority"), so left as walked, a task
 * would change place because somebody edited it.
 */
export async function fetchAllTasks<T = Task>(
  url: string,
  options: FetchAllPagesOptions = {},
): Promise<FetchAllPagesResult<T>> {
  const result = await fetchAllPages<T>(url, 'tasks', options)
  const tasks = result.items as Array<Partial<Task>>
  tasks.sort((a, b) =>
    Number(a.completed ?? false) - Number(b.completed ?? false) ||
    (b.priority ?? 0) - (a.priority ?? 0) ||
    newestFirst(a, b))
  return result
}

async function walkPages<T>(
  url: string,
  itemsKey: string,
  options: FetchAllPagesOptions,
): Promise<FetchAllPagesResult<T>> {
  const {
    pageSize = DEFAULT_PAGE_SIZE,
    maxPages = DEFAULT_MAX_PAGES,
    fetchImpl = fetch,
    alsoCollect,
    init,
  } = options

  // By id, so a row sent again replaces the earlier copy. A row without an id is kept as it came.
  const rows = new Map<unknown, T>()
  const collected: unknown[] = []
  let cursor = ''
  let pages = 0
  let truncated = false
  let serverTime: string | undefined

  for (;;) {
    if (pages >= maxPages) {
      truncated = true
      break
    }

    const separator = url.includes('?') ? '&' : '?'
    const response = await fetchImpl(
      `${url}${separator}limit=${pageSize}&cursor=${encodeURIComponent(cursor)}`,
      init,
    )
    pages += 1

    if (!response.ok) {
      // Throwing beats returning what we have: a partial list that presents as
      // complete is the failure this helper exists to prevent.
      throw new Error(`Failed to read page ${pages} of ${url} (${response.status})`)
    }

    const body = await response.json()
    const pageItems: T[] = body?.[itemsKey] ?? []
    for (const item of pageItems) {
      rows.set((item as { id?: unknown } | null)?.id ?? Symbol('no id'), item)
    }
    if (pages === 1 && typeof body?.serverTime === 'string') serverTime = body.serverTime

    if (alsoCollect && Array.isArray(body?.[alsoCollect])) {
      collected.push(...body[alsoCollect])
    }

    if (typeof body?.nextCursor !== 'string' || !body.nextCursor) {
      const { total, limit } = body?.meta ?? {}
      truncated = typeof limit === 'number' && pageItems.length >= limit && total > rows.size
      break
    }
    cursor = body.nextCursor
  }

  return { items: [...rows.values()], truncated, collected, ...(serverTime ? { serverTime } : {}) }
}
