/**
 * Downloading an account's tasks while they change (ADEV-1610).
 *
 * Pages were asked for by position, so a task added between two pages pushed a
 * row onto the next page and it came back twice, and a deleted one pulled a row
 * onto a page already read and it never came. The server here pages both ways,
 * as `/api/v1/tasks` does, so these fail on `offset` and pass on `cursor`.
 */

import { describe, it, expect, vi } from 'vitest'
import { fetchAllTasks } from '@/lib/api-paginate'

interface Row {
  id: string
  createdAt: string
  updatedAt: string
  title?: string
  priority?: number
  completed?: boolean
}

/** An ordered stamp, for n under 10. */
const at = (n: number) => `2026-01-01T00:00:0${n}.000Z`
const rowAt = (n: number): Row => ({ id: `t${n}`, createdAt: at(n), updatedAt: at(n) })
const ids = (rows: Row[]) => rows.map(r => r.id)
const key = (r: Row) => `${r.updatedAt}|${r.id}`

/** By `offset` newest first, by `cursor` in (updatedAt, id) order. */
function server(rows: Row[], betweenPages: () => void) {
  let calls = 0
  return vi.fn(async (input: string) => {
    if (calls++ === 1) betweenPages()
    const params = new URL(input, 'http://x').searchParams
    const limit = Number(params.get('limit'))
    const cursor = params.get('cursor')
    const answer = (tasks: Row[], nextCursor?: string) => ({
      ok: true,
      status: 200,
      json: async () => ({ tasks, nextCursor, meta: { total: rows.length, offset: 0, limit } }),
    })
    if (cursor === null) {
      const offset = Number(params.get('offset') ?? 0)
      const newest = [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      return answer(newest.slice(offset, offset + limit))
    }
    const left = [...rows].sort((a, b) => (key(a) < key(b) ? -1 : 1)).filter(r => key(r) > cursor)
    const tasks = left.slice(0, limit)
    return answer(tasks, left.length > limit ? key(tasks[tasks.length - 1]) : undefined)
  })
}

const walk = async (rows: Row[], betweenPages: () => void = () => {}) =>
  (await fetchAllTasks<Row>('/api/v1/tasks', { pageSize: 2, fetchImpl: server(rows, betweenPages) as never })).items

describe('fetchAllTasks while the account changes (ADEV-1610)', () => {
  it('returns every task once when one is added between two pages', async () => {
    const rows = [1, 2, 3, 4].map(rowAt)
    const items = await walk(rows, () => { rows.push(rowAt(5)) })
    expect(ids(items).sort()).toEqual(['t1', 't2', 't3', 't4', 't5'])
  })

  // One each from the first page of either order.
  it.each([1, 4])('skips no other task when t%i is deleted between two pages', async gone => {
    const rows = [1, 2, 3, 4].map(rowAt)
    const items = await walk(rows, () => { rows.splice(gone - 1, 1) })
    // The deleted row may already have been read; the next delta's `deletedIds` drops it.
    const kept = ids(items).filter(id => id !== `t${gone}`)
    expect(kept.sort()).toEqual([1, 2, 3, 4].filter(n => n !== gone).map(n => `t${n}`))
  })

  it('keeps one row, the newer, for a task edited after its page was read', async () => {
    const rows = [1, 2, 3, 4].map(rowAt)
    const items = await walk(rows, () => { rows[0] = { ...rows[0], title: 'edited', updatedAt: at(9) } })
    expect(ids(items)).toEqual(['t4', 't3', 't2', 't1'])
    expect(items[3].title).toBe('edited')
  })

  it("keeps the route's order whatever was edited last: open, then priority, then newest", async () => {
    const rows: Row[] = [
      { ...rowAt(1), completed: true, priority: 3 },
      { ...rowAt(2), priority: 1, updatedAt: at(9) },
      { ...rowAt(3), priority: 1 },
      { ...rowAt(4), priority: 2 },
    ]
    expect(ids(await walk(rows))).toEqual(['t4', 't3', 't2', 't1'])
  })
})
