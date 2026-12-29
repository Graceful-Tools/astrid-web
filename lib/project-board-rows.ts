/**
 * The multi-list project board (AWTD-1660): each chosen list is a row (a
 * swimlane) and the board's status columns stay columns.
 *
 * Pure and client-safe. Which lists are rows is decided here; which cards each
 * row and column holds is lib/board-presentation.ts, for every board.
 *
 * Which lists are rows is saved per person per project on the server
 * (`ProjectBoardView`, GET/PUT /api/v1/projects/:id/board-rows). `null` means
 * nothing saved yet, and the board shows the project's own lists; `[]` is a
 * board the person emptied on purpose.
 */
import type { TaskList } from '@/types/task'
import { isDomainList } from '@/lib/list-flavors'
import {
  DEFAULT_RECENTLY_COMPLETED_WINDOW,
  type RecentlyCompletedWindow,
} from '@/lib/recently-completed-window'
import { contrast } from '@/lib/design/contrast'
import type { Rgb } from '@/lib/design/tokens'

export { PROJECT_BOARD_LIST_DRAG_TYPE, readDraggedListId } from '@/lib/project-board-list-drag'

/** The most rows one board may save (the API refuses more). */
export const PROJECT_BOARD_MAX_ROWS = 100

/** When a list was made, in ms; an API or cached row carries a string. No readable time, null included, comes last. */
function createdAtMs(list: TaskList): number {
  const ms = new Date(list.createdAt ?? NaN).getTime()
  return Number.isNaN(ms) ? Number.MAX_SAFE_INTEGER : ms
}

/**
 * The project's own domain lists, oldest first, then by id. Never the order they arrive in: the
 * server and the browser cache each have their own, so a board opened with a different list on top
 * from one visit to the next (ADEV-1277). The rule is astrid-core's `board_rows`; this draws the
 * same order before core has loaded, held to it by core-rules-board-rows-adev-1279.test.ts.
 */
export function defaultBoardRowListIds(projectId: string, lists: TaskList[]): string[] {
  return lists
    .filter(list => list.projectId === projectId && isDomainList(list))
    .sort((a, b) => createdAtMs(a) - createdAtMs(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(list => list.id)
}

/**
 * The lists to draw as rows. Saved ids the person can no longer see, repeats,
 * and anything that is not a domain list (status rows, labels) are dropped.
 */
export function resolveBoardRows(
  savedListIds: string[] | null,
  projectId: string,
  lists: TaskList[],
): TaskList[] {
  const ids = savedListIds ?? defaultBoardRowListIds(projectId, lists)
  const byId = new Map(lists.filter(isDomainList).map(list => [list.id, list]))
  const seen = new Set<string>()
  const rows: TaskList[] = []
  for (const id of ids) {
    const list = byId.get(id)
    if (!list || seen.has(id)) continue
    seen.add(id)
    rows.push(list)
  }
  return rows
}

export function addBoardRow(rowIds: string[], listId: string): string[] {
  return rowIds.includes(listId) ? rowIds : [...rowIds, listId]
}

export function removeBoardRow(rowIds: string[], listId: string): string[] {
  return rowIds.filter(id => id !== listId)
}

/** Lists that could be added: domain lists that are not rows yet. */
export function boardRowCandidates(lists: TaskList[], rowIds: string[]): TaskList[] {
  const rows = new Set(rowIds)
  const seen = new Set<string>()
  return lists
    .filter(list => isDomainList(list) && !list.isVirtual && !rows.has(list.id))
    .filter(list => (seen.has(list.id) ? false : (seen.add(list.id), true)))
    .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
}

/** The row header's text colour on a list's colour: whichever of white or near-black reads better. */
export function boardRowTextColor(background: string | undefined | null): string | undefined {
  const match = /^#?([0-9a-f]{6})$/i.exec((background ?? '').trim())
  if (!match) return undefined
  const value = parseInt(match[1], 16)
  const rgb: Rgb = [(value >> 16) & 255, (value >> 8) & 255, value & 255]
  return contrast(rgb, [255, 255, 255]) >= contrast(rgb, [0, 0, 0]) ? 'white' : 'black'
}

/** A row list's Done window in hours when it is a plain duration; null when it is calendar-based. */
export function boardDoneWindowHours(list: TaskList): number | null {
  const window = (list.recentlyCompletedWindow ?? DEFAULT_RECENTLY_COMPLETED_WINDOW) as RecentlyCompletedWindow
  if (window.kind !== 'duration') return null
  const perUnit = { hour: 1, day: 24, week: 168, month: 720 }[window.unit]
  return window.amount * perUnit
}
