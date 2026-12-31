/**
 * ADEV-1602: an open page asked for changes since the cursor the background sync keeps in IndexedDB.
 * On reconnect that sync runs first and moves the cursor, so the page's own refresh heard nothing.
 * The hook, the sync fetch and IndexedDB are real here; only the server is fake.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { Task, TaskList } from '@/types/task'
import { SYNC_CURSOR_MAX_AGE_MS } from '@/lib/sync-cursor-age'

const toastApi = vi.hoisted(() => ({ toast: () => undefined }))
const live = vi.hoisted(() => ({ onTaskCreated: null as null | ((event: unknown) => void) }))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => toastApi }))
vi.mock('@/hooks/use-sse-subscription', () => ({
  useTaskSSEEvents: (handlers: { onTaskCreated: (event: unknown) => void }) => { live.onTaskCreated = handlers.onTaskCreated },
  useSSESubscription: () => undefined,
}))
vi.mock('@/lib/sse-manager', () => ({ SSEManager: { onReconnection: () => () => undefined } }))
vi.mock('@/lib/image-cache', () => ({ preloadUserAvatars: vi.fn() }))

import { useTaskListState } from '@/hooks/task-manager/useTaskListState'
import { offlineDB, OfflineListOperations, OfflineSyncCursorOperations, OfflineTaskOperations } from '@/lib/offline-db'

type Row = { id: string; title?: string; name?: string; at: number }

/** The server: rows and tombstones stamped with its own clock, which moves on every request and write. */
const server = {
  clock: 0,
  down: false,
  tasks: new Map<string, Row>(),
  lists: new Map<string, Row>(),
  gone: [] as { kind: 'tasks' | 'lists'; id: string; at: number }[],
  requests: [] as string[],
  save(kind: 'tasks' | 'lists', id: string, text = id) {
    this[kind].set(id, { id, title: text, name: text, at: ++this.clock })
  },
  remove(kind: 'tasks' | 'lists', id: string) {
    this[kind].delete(id)
    this.gone.push({ kind, id, at: ++this.clock })
  },
  answer(url: string) {
    this.requests.push(url)
    if (this.down) throw new TypeError('Failed to fetch')
    const at = ++this.clock
    const { pathname, searchParams } = new URL(url, 'http://x')
    const kind = pathname === '/api/v1/tasks' ? 'tasks' : pathname === '/api/v1/lists' ? 'lists' : null
    if (!kind) return { lists: [] }
    const param = searchParams.get('updatedSince')
    const since = param ? Date.parse(param) : null
    const rows = [...this[kind].values()].filter(row => since === null || row.at > since)
    return {
      [kind]: rows,
      ...(since === null ? {} : { deletedIds: this.gone.filter(g => g.kind === kind && g.at > since).map(g => g.id) }),
      serverTime: new Date(at).toISOString(),
      meta: { total: rows.length, limit: 1000, offset: 0 },
    }
  },
}

const iso = () => new Date(server.clock).toISOString()

/** What the background sync does on reconnect: the cache holds everything, the shared cursor moves to now. */
async function backgroundSync() {
  await offlineDB.tasks.clear()
  await offlineDB.lists.clear()
  await OfflineTaskOperations.saveTasks([...server.tasks.values()] as unknown as Task[])
  await OfflineListOperations.saveLists([...server.lists.values()] as unknown as TaskList[])
  server.clock++
  await OfflineSyncCursorOperations.setCursor('task', iso())
  await OfflineSyncCursorOperations.setCursor('list', iso())
}

const openPage = () => renderHook(() => useTaskListState({
  effectiveSession: { user: { id: 'user-1' } },
  selectedListId: 'my-tasks',
  setSelectedListId: () => undefined,
  setSelectedTaskId: () => undefined,
  selectedTaskId: '',
}))
type Page = ReturnType<typeof openPage>['result']

const titles = (page: Page) => page.current.tasks.map(task => task.title).sort()
const names = (page: Page) => page.current.lists.map(list => list.name).sort()
const reload = (page: Page) => act(async () => { await page.current.loadData() })
const taskRequests = () => server.requests.filter(url => url.startsWith('/api/v1/tasks'))

beforeEach(async () => {
  await offlineDB.clearAll()
  Object.assign(server, { clock: Date.now() - 60_000, down: false, tasks: new Map(), lists: new Map(), gone: [], requests: [] })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(server.answer(String(url))), {
    headers: { 'Content-Type': 'application/json' },
  })))
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  server.save('tasks', 'milk')
  server.save('tasks', 'bread')
  server.save('lists', 'home')
  server.save('lists', 'work')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('an open page catches up on what the background sync already took (ADEV-1602)', () => {
  it('shows tasks and lists added, changed and deleted while it was offline', async () => {
    const { result: page } = openPage()
    await waitFor(() => expect(titles(page)).toEqual(['bread', 'milk']))

    server.save('tasks', 'eggs')
    server.save('tasks', 'milk', 'oat milk')
    server.remove('tasks', 'bread')
    server.save('lists', 'garden')
    server.save('lists', 'home', 'house')
    server.remove('lists', 'work')
    await backgroundSync()
    await reload(page)

    expect(titles(page)).toEqual(['eggs', 'oat milk'])
    expect(names(page)).toEqual(['garden', 'house'])
  })

  it('still asks only for changes, each time since its own last answer', async () => {
    const { result: page } = openPage()
    await waitFor(() => expect(titles(page)).toHaveLength(2))
    await reload(page)
    await reload(page)

    const since = taskRequests().map(url => new URL(url, 'http://x').searchParams.get('updatedSince'))
    expect(since[0]).toBeNull()
    expect(since[1]).not.toBeNull()
    expect(Date.parse(since[2]!)).toBeGreaterThan(Date.parse(since[1]!))
  })

  it('misses nothing after a refresh that failed', async () => {
    const { result: page } = openPage()
    await waitFor(() => expect(titles(page)).toHaveLength(2))

    server.save('tasks', 'eggs')
    server.down = true
    await reload(page)
    server.down = false
    await backgroundSync()
    await reload(page)

    expect(titles(page)).toEqual(['bread', 'eggs', 'milk'])
  })

  it('catches up when the page was opened offline from saved data', async () => {
    await backgroundSync()
    server.down = true
    const { result: page } = openPage()
    await waitFor(() => expect(titles(page)).toEqual(['bread', 'milk']))
    await waitFor(() => expect(taskRequests()).toHaveLength(1))

    server.save('tasks', 'eggs')
    server.remove('tasks', 'bread')
    server.down = false
    await backgroundSync()
    await reload(page)

    expect(titles(page)).toEqual(['eggs', 'milk'])
  })

  it('shows the saved tasks too when a live one arrived before they were read', async () => {
    server.down = true
    const { result: page } = openPage()
    await waitFor(() => expect(taskRequests()).toHaveLength(1))
    server.save('tasks', 'eggs')
    act(() => live.onTaskCreated!({ id: 'eggs', title: 'eggs' }))
    expect(titles(page)).toEqual(['eggs'])

    server.down = false
    await backgroundSync()
    await reload(page)

    expect(titles(page)).toEqual(['bread', 'eggs', 'milk'])
  })

  it('reads everything again once its own position is older than deletions are kept for (AWTD-993)', async () => {
    const { result: page } = openPage()
    await waitFor(() => expect(titles(page)).toHaveLength(2))

    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + SYNC_CURSOR_MAX_AGE_MS + 1000)
    await backgroundSync()
    await reload(page)

    expect(taskRequests().at(-1)).not.toContain('updatedSince')
  })
})
