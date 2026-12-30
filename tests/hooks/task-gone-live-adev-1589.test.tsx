/**
 * ADEV-1589: the open page must drop a task on `task_deleted` as the server sends it,
 * `{ taskId }`. The hook read `data.id`, which no server path sends, so the row stayed until a
 * reload. Only the connection is replaced here: the event goes through both real hooks.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import React from 'react'
import type { Task } from '@/types/task'

type Subscriber = { types: readonly string[]; callback: (event: unknown) => void }
const live = vi.hoisted(() => ({ subscribers: new Set<Subscriber>() }))
const fetchSyncPayload = vi.hoisted(() => vi.fn())
const toastApi = vi.hoisted(() => ({ toast: () => undefined }))

// The shared setup replaces this hook; the bug was inside it.
vi.unmock('@/hooks/use-sse-subscription')
vi.mock('@/hooks/use-toast', () => ({ useToast: () => toastApi }))
vi.mock('@/lib/api', () => ({ apiGet: vi.fn() }))
vi.mock('@/hooks/task-manager/load-from-cache', () => ({
  seedFromCache: vi.fn(async () => ({ tasks: [], lists: [], hasData: false })),
}))
vi.mock('@/hooks/task-manager/sync-fetch', () => ({ fetchSyncPayload }))
vi.mock('@/lib/image-cache', () => ({ preloadUserAvatars: vi.fn() }))
vi.mock('@/lib/sse-manager', () => ({
  SSEManager: {
    onReconnection: () => () => undefined,
    onConnectionChange: () => () => undefined,
    getConnectionStatus: () => ({ isConnected: true }),
    subscribe: (types: readonly string[], callback: Subscriber['callback']) => {
      const subscriber = { types, callback }
      live.subscribers.add(subscriber)
      return () => { live.subscribers.delete(subscriber) }
    },
  },
}))

const { useTaskListState } = await import('@/hooks/task-manager/useTaskListState')
const current: { hook: ReturnType<typeof useTaskListState> | null } = { hook: null }
const setSelectedTaskId = vi.fn()

function Harness() {
  const hook = useTaskListState({
    effectiveSession: { user: { id: 'user-1' } },
    selectedListId: 'mine',
    setSelectedListId: vi.fn(),
    setSelectedTaskId,
    selectedTaskId: 'moved',
  })
  React.useEffect(() => { current.hook = hook })
  return <ul>{hook.tasks.map(task => <li key={task.id}>{task.title}</li>)}</ul>
}

const task = (id: string) => ({ id, title: `Task ${id}`, completed: false, lists: [{ id: 'mine', name: 'Mine' }] }) as unknown as Task

beforeEach(() => {
  vi.clearAllMocks()
  live.subscribers.clear()
  current.hook = null
  fetchSyncPayload.mockResolvedValue({
    tasks: [task('moved'), task('stays')], lists: [], deletedTaskIds: [], deletedListIds: [],
    tasksIsDelta: false, listsIsDelta: false, truncated: false,
  })
})

describe('a task that is gone leaves the open page (ADEV-1589)', () => {
  it('drops the row and closes its details', async () => {
    const page = render(<Harness />)
    await waitFor(() => expect(current.hook).not.toBeNull())
    act(() => { current.hook!.setTasks([task('moved'), task('stays')]) })
    expect(page.getByText('Task moved')).toBeTruthy()

    const event = { type: 'task_deleted', timestamp: new Date().toISOString(), data: { taskId: 'moved' } }
    act(() => {
      for (const { types, callback } of [...live.subscribers]) if (types.includes(event.type)) callback(event)
    })

    expect(page.queryByText('Task moved')).toBeNull()
    expect(page.getByText('Task stays')).toBeTruthy()
    expect(setSelectedTaskId).toHaveBeenCalledWith('')
  })
})
