/**
 * ADEV-1601: the background sync can finish while the page is still reading the saved copy. The page
 * had read no tasks, then found the cursor that sync had just written, and asked the server only for
 * what changed since. The answer was nothing, so every list looked empty until the next full load.
 * The page must ask for changes only since the copy it actually read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import React from 'react'
import type { Task } from '@/types/task'

const toastApi = vi.hoisted(() => ({ toast: () => undefined }))
const apiGet = vi.hoisted(() => vi.fn())

vi.mock('@/hooks/use-toast', () => ({ useToast: () => toastApi }))
vi.mock('@/lib/api', () => ({ apiGet }))
vi.mock('@/lib/image-cache', () => ({ preloadUserAvatars: vi.fn() }))
vi.mock('@/lib/sse-manager', () => ({ SSEManager: { onReconnection: () => () => undefined } }))

const { OfflineListOperations, OfflineSyncCursorOperations, OfflineTaskOperations, offlineDB } = await import('@/lib/offline-db')
const { useTaskListState } = await import('@/hooks/task-manager/useTaskListState')

const milk = { id: 'milk', title: 'Buy milk', completed: false, lists: [{ id: 'home' }] } as unknown as Task
// The person's own list, so its tasks come from the account read under test.
const home = { id: 'home', name: 'Home', ownerId: 'user-1' }
const session ={ user: { id: 'user-1' } }
const noop = () => undefined

function Page() {
  const { tasks, loading } = useTaskListState({
    effectiveSession: session,
    selectedListId: 'home',
    setSelectedListId: noop,
    setSelectedTaskId: noop,
    selectedTaskId: '',
  })
  return <ul aria-busy={loading}>{tasks.map(task => <li key={task.id}>{task.title}</li>)}</ul>
}

const askedForTasks = () => apiGet.mock.calls.map(([url]) => String(url)).filter(url => url.startsWith('/api/v1/tasks'))

async function saveSync() {
  await OfflineTaskOperations.saveTasks([milk])
  await OfflineSyncCursorOperations.setCursor('task', new Date().toISOString())
}

beforeEach(async () => {
  await offlineDB.clearOnPageLoad()
  await offlineDB.clearAll()
  apiGet.mockReset().mockImplementation(async (url: string) => {
    // Nothing has changed since any cursor; without one the server sends everything.
    const all = !url.includes('updatedSince=')
    return { ok: true, status: 200, json: async () => ({ tasks: all ? [milk] : [], lists: all ? [home] : [] }) }
  })
})
afterEach(() => { vi.restoreAllMocks() })

describe('ADEV-1601: a sync that finishes while the page reads its saved copy', () => {
  it('still shows the tasks', async () => {
    const getLists = OfflineListOperations.getLists.bind(OfflineListOperations)
    vi.spyOn(OfflineListOperations, 'getLists').mockImplementationOnce(async () => {
      const lists = await getLists()
      // Long enough for the page's own read of the tasks, which finds none.
      await new Promise(resolve => setTimeout(resolve, 50))
      await saveSync()
      return lists
    })

    const page = render(<Page />)

    await waitFor(() => expect(askedForTasks()).toHaveLength(1))
    expect(await page.findByText('Buy milk')).toBeTruthy()
  })

  it('still asks only for changes when the saved copy is the one on screen', async () => {
    await saveSync()

    const page = render(<Page />)

    expect(await page.findByText('Buy milk')).toBeTruthy()
    await waitFor(() => expect(askedForTasks()).toHaveLength(1))
    expect(askedForTasks()[0]).toContain('updatedSince=')
  })
})
