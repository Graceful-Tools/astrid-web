/**
 * ADEV-1604: the background sync saved the browser's clock, read after the fetch and the cache
 * writes, as "synced up to here". A row changed while the server was reading was older than that
 * marker, so no later sync asked for it and the offline copy kept the old version.
 *
 * The server here answers `updatedSince` for real, against its own clock, and lets a test change a
 * row between the read and the response.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Row = { id: string; title: string; updatedAt: number }

const store = vi.hoisted(() => ({
  cursors: new Map<string, { entity: string; cursor: string; lastSync: number }>(),
  task: new Map<string, { title: string }>(),
  list: new Map<string, { title: string }>(),
}))

vi.mock('@/lib/cache-manager', () => {
  const put = (entity: 'task' | 'list') => async (row: Row) => { store[entity].set(row.id, row) }
  const putAll = (entity: 'task' | 'list') => async (rows: Row[]) => {
    store[entity].clear()
    rows.forEach(row => store[entity].set(row.id, row))
  }
  const remove = (entity: 'task' | 'list') => async (id: string) => { store[entity].delete(id) }
  return {
    CacheManager: {
      setTask: put('task'), setTasks: putAll('task'), removeTask: remove('task'),
      setList: put('list'), setLists: putAll('list'), removeList: remove('list'),
    },
  }
})

vi.mock('@/lib/offline-sync', () => ({
  OfflineSyncManager: { syncPendingMutations: vi.fn(async () => undefined) },
}))

vi.mock('@/lib/offline-db', () => ({
  OfflineSyncCursorOperations: {
    getCursor: async (entity: string) => store.cursors.get(entity),
    setCursor: async (entity: string, cursor: string) => {
      store.cursors.set(entity, { entity, cursor, lastSync: Date.now() })
    },
  },
}))

vi.mock('@/lib/cross-tab-sync', () => ({ CrossTabSync: {} }))

import { DataSyncManager } from '@/lib/data-sync'

const START = Date.parse('2026-06-01T12:00:00.000Z')

/** The server's clock, which the browser's (`Date`) may run ahead of. */
let serverNow: number
let rows: Record<'task' | 'list', Row[]>
let duringRead: Partial<Record<'task' | 'list', () => void>>
/** Set to answer each page with one task out of this many, which runs into the page cap. */
let endlessTotal: number | undefined
let sendsServerTime: boolean

function tick(ms: number) {
  serverNow += ms
  vi.setSystemTime(Date.now() + ms)
}

function change(entity: 'task' | 'list', title: string) {
  rows[entity] = [{ id: `${entity}-1`, title, updatedAt: serverNow }]
}

async function server(input: RequestInfo | URL) {
  const url = new URL(String(input), 'http://localhost')
  const entity = url.pathname.endsWith('/tasks') ? 'task' : 'list'
  const since = url.searchParams.get('updatedSince')
  const serverTime = new Date(serverNow).toISOString()
  const read = rows[entity].filter(row => !since || row.updatedAt > Date.parse(since))
  tick(100)
  duringRead[entity]?.()
  delete duringRead[entity]
  tick(100)
  const meta = endlessTotal && entity === 'task'
    ? { total: endlessTotal, limit: 1 }
    : { total: read.length, limit: 1000 }
  return new Response(JSON.stringify({
    [`${entity}s`]: read,
    ...(sendsServerTime ? { serverTime } : {}),
    meta,
  }))
}

describe.each(['task', 'list'] as const)('ADEV-1604: a %s changed while the background sync reads', entity => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(START)
    serverNow = START
    rows = { task: [], list: [] }
    duringRead = {}
    endlessTotal = undefined
    sendsServerTime = true
    store.cursors.clear()
    store.task.clear()
    store.list.clear()
    vi.stubGlobal('fetch', vi.fn(server))
    vi.stubGlobal('navigator', { onLine: true })
    change(entity, 'before')
    tick(1000)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const saved = () => store[entity].get(`${entity}-1`)?.title

  it('reaches the offline copy on the sync after a full one', async () => {
    duringRead[entity] = () => change(entity, 'after')
    await DataSyncManager.performFullSync()
    expect(saved()).toBe('before')

    tick(1000)
    await DataSyncManager.performIncrementalSync()
    expect(saved()).toBe('after')
  })

  it('reaches the offline copy on the sync after an incremental one', async () => {
    await DataSyncManager.performFullSync()
    tick(1000)
    duringRead[entity] = () => change(entity, 'after')
    await DataSyncManager.performIncrementalSync()
    expect(saved()).toBe('before')

    tick(1000)
    await DataSyncManager.performIncrementalSync()
    expect(saved()).toBe('after')
  })

  it('reaches it when the browser clock runs ten minutes fast', async () => {
    vi.setSystemTime(Date.now() + 10 * 60 * 1000)
    await DataSyncManager.performFullSync()

    tick(1000)
    change(entity, 'after')
    tick(1000)
    await DataSyncManager.performIncrementalSync()
    expect(saved()).toBe('after')
  })

  it('leaves the marker alone when the server sends no time', async () => {
    sendsServerTime = false
    await DataSyncManager.performFullSync()
    expect(store.cursors.has(entity)).toBe(false)
  })

  if (entity === 'task') {
    it('leaves the marker alone when the read was cut short', async () => {
      endlessTotal = 1000
      await DataSyncManager.performFullSync()
      expect(store.cursors.has('task')).toBe(false)

      endlessTotal = undefined
      await DataSyncManager.performFullSync()
      const complete = store.cursors.get('task')?.cursor
      expect(complete).toBeDefined()

      tick(1000)
      change('task', 'after')
      tick(1000)
      endlessTotal = 1000
      await DataSyncManager.performIncrementalSync()
      expect(store.cursors.get('task')?.cursor).toBe(complete)
    })
  }
})
