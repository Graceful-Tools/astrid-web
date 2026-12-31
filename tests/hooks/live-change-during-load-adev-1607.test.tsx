/**
 * ADEV-1607: a change that arrives live while the page is reading everything from the server. The
 * answer was read before the change, and it replaced what was on screen, so the change was lost: a
 * list opened with 0 tasks although its task had arrived. The hook, the sync fetch and IndexedDB are
 * real here; only the server and the live stream are fake.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'

const toastApi = vi.hoisted(() => ({ toast: () => undefined }))
const live = vi.hoisted(() => ({
  tasks: null as null | Record<'onTaskCreated' | 'onTaskUpdated' | 'onTaskDeleted' | 'onCommentCreated', (data: unknown) => void>,
  lists: null as null | ((event: unknown) => void),
}))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => toastApi }))
vi.mock('@/hooks/use-sse-subscription', () => ({
  useTaskSSEEvents: (handlers: typeof live.tasks) => { live.tasks = handlers },
  useSSESubscription: (_types: unknown, handler: typeof live.lists) => { live.lists = handler },
}))
vi.mock('@/lib/sse-manager', () => ({ SSEManager: { onReconnection: () => () => undefined } }))
vi.mock('@/lib/image-cache', () => ({ preloadUserAvatars: vi.fn() }))

import { useTaskListState } from '@/hooks/task-manager/useTaskListState'
import { hasLoaded } from '@/hooks/use-first-load'
import { offlineDB } from '@/lib/offline-db'

const task = (id: string, title = id) => ({ id, title, lists: [{ id: 'home' }] })

/** Each read of /tasks and /lists has read its rows already, and waits here to be delivered. */
let deliver: () => void
let asked: string[]

const openPage = (selectedListId = 'my-tasks') => renderHook(() => useTaskListState({
  effectiveSession: { user: { id: 'user-1' } },
  selectedListId,
  setSelectedListId: () => undefined,
  setSelectedTaskId: () => undefined,
  selectedTaskId: '',
})).result
type Page = ReturnType<typeof openPage>

const titles = (page: Page) => page.current.tasks.map(t => t.title).sort()
const names = (page: Page) => page.current.lists.map(l => l.name).sort()

beforeEach(async () => {
  await offlineDB.clearAll()
  asked = []
  const delivered = new Promise<void>(resolve => { deliver = resolve })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const { pathname, searchParams } = new URL(String(url), 'http://x')
    const body =
      pathname === '/api/v1/tasks' ? { tasks: searchParams.get('listId') ? [] : [task('milk'), task('bread')] }
      : pathname === '/api/v1/lists' ? { lists: [{ id: 'home', name: 'home' }, { id: 'work', name: 'work' }] }
      : { lists: [] }
    asked.push(String(url))
    if (pathname === '/api/v1/tasks' || pathname === '/api/v1/lists') await delivered
    return new Response(JSON.stringify({ ...body, serverTime: new Date().toISOString() }), {
      headers: { 'Content-Type': 'application/json' },
    })
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function whileLoading(change: () => void) {
  const page = openPage()
  await waitFor(() => expect(asked.filter(url => /\/api\/v1\/(tasks|lists)\?/.test(url))).toHaveLength(2))
  act(change)
  await act(async () => { deliver() })
  await waitFor(() => expect(page.current.loading).toBe(false))
  return page
}

describe('a live change that arrives while the page loads (ADEV-1607)', () => {
  it('keeps a task that was added', async () => {
    const page = await whileLoading(() => live.tasks!.onTaskCreated(task('eggs')))
    expect(titles(page)).toEqual(['bread', 'eggs', 'milk'])
  })

  it('keeps a task that was changed, or moved to where this person sees it', async () => {
    const page = await whileLoading(() => {
      live.tasks!.onTaskUpdated({ v1Task: task('milk', 'oat milk') })
      live.tasks!.onTaskUpdated({ v1Task: task('eggs') })
    })
    expect(titles(page)).toEqual(['bread', 'eggs', 'oat milk'])
  })

  it('does not bring back a task that was deleted', async () => {
    const page = await whileLoading(() => live.tasks!.onTaskDeleted('bread'))
    expect(titles(page)).toEqual(['milk'])
  })

  it('keeps lists added, renamed and deleted', async () => {
    const page = await whileLoading(() => {
      live.lists!({ type: 'list_created', data: { id: 'garden', name: 'garden' } })
      live.lists!({ type: 'list_updated', data: { id: 'home', name: 'house' } })
      live.lists!({ type: 'list_deleted', data: { id: 'work' } })
    })
    expect(names(page)).toEqual(['garden', 'house'])
  })

  it('keeps a task added to a public list while that list is read', async () => {
    const page = openPage('public-list')
    let deliverList!: () => void
    const listDelivered = new Promise<void>(resolve => { deliverList = resolve })
    const answer = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const response = await answer(url, init)
      if (String(url).includes('listId=')) await listDelivered
      return response
    })
    await act(async () => { deliver() })
    await waitFor(() => expect(asked.some(url => url.includes('listId=public-list'))).toBe(true))

    act(() => live.tasks!.onTaskCreated({ id: 'eggs', title: 'eggs', lists: [{ id: 'public-list' }] }))
    await act(async () => { deliverList() })
    await waitFor(() => expect(hasLoaded('public-list')).toBe(true))
    expect(titles(page)).toEqual(['bread', 'eggs', 'milk'])
  })

  it('shows a task once when the answer has it too', async () => {
    const page = await whileLoading(() => live.tasks!.onTaskCreated(task('milk')))
    expect(titles(page)).toEqual(['bread', 'milk'])
  })
})
