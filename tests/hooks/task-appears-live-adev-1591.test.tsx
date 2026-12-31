/**
 * ADEV-1591: a task moved onto a list, or assigned to somebody, must appear on the open page of a
 * person who can now see it. The page only edited rows it already held, and it never listened to
 * `task_assigned`, which a new assignee gets INSTEAD of `task_updated`. Only the connection is
 * replaced here: each event, as the server sends it, goes through both real hooks.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import React from 'react'
import type { Task } from '@/types/task'

type Subscriber = { types: readonly string[]; callback: (event: unknown) => void }
const live = vi.hoisted(() => ({ subscribers: new Set<Subscriber>() }))
const fetchSyncPayload = vi.hoisted(() => vi.fn())
const toastApi = vi.hoisted(() => ({ toast: () => undefined }))

// The shared setup replaces this hook with one that hears nothing.
vi.unmock('@/hooks/use-sse-subscription')
vi.mock('@/hooks/use-toast', () => ({ useToast: () => toastApi }))
vi.mock('@/lib/api', () => ({ apiGet: vi.fn(async () => ({ json: async () => ({ lists: [] }) })) }))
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

const session = { user: { id: 'user-1' } }
const noop = () => undefined

let addRow: (row: Task) => void = noop

function Page() {
  const { tasks, setTasks } = useTaskListState({
    effectiveSession: session,
    selectedListId: 'b',
    setSelectedListId: noop,
    setSelectedTaskId: noop,
    selectedTaskId: '',
  })
  React.useEffect(() => { addRow = row => setTasks(prev => [...prev, row]) }, [setTasks])
  return <ul>{tasks.map(task => <li key={task.id}>{`${task.title} in ${task.lists?.map(list => list.name).join()}`}</li>)}</ul>
}

const fullTask = (id: string, title: string) =>
  ({ id, title, completed: false, lists: [{ id: 'b', name: 'B' }], listIds: ['b'], comments: [] }) as unknown as Task

/** The agent projection every task event carries: no status and no web lists. */
const agentTask = (id: string, title: string) => ({ id, title, completed: false, listId: 'b' })

const send = (type: string, data: unknown) => act(() => {
  const event = { type, timestamp: new Date().toISOString(), data }
  for (const { types, callback } of [...live.subscribers]) if (types.includes(type)) callback(event)
})

async function openPage() {
  const page = render(<Page />)
  await waitFor(() => expect(page.getByText('Already here in B')).toBeTruthy())
  return page
}

beforeEach(() => {
  vi.clearAllMocks()
  live.subscribers.clear()
  fetchSyncPayload.mockResolvedValue({
    tasks: [fullTask('here', 'Already here')], lists: [{ id: 'b', name: 'B' }], deletedTaskIds: [], deletedListIds: [],
    tasksIsDelta: false, listsIsDelta: false, truncated: false,
  })
})

describe('a task the person can now see appears on the open page (ADEV-1591)', () => {
  it.each(['task_updated', 'task_completed', 'task_assigned'])('adds it from %s carrying the full task', async type => {
    const page = await openPage()
    send(type, { taskId: 'moved', task: agentTask('moved', 'Moved'), v1Task: fullTask('moved', 'Moved') })
    expect(page.getByText('Moved in B')).toBeTruthy()
    expect(page.getAllByRole('listitem')).toHaveLength(2)
  })

  it('adds nothing from the short form a former assignee is sent', async () => {
    const page = await openPage()
    send('task_updated', { taskId: 'moved', task: agentTask('moved', 'Moved') })
    expect(page.getAllByRole('listitem')).toHaveLength(1)
  })

  it('still edits a row it holds in place, from either form', async () => {
    const page = await openPage()
    send('task_updated', { taskId: 'here', task: agentTask('here', 'Short') })
    expect(page.getByText('Short in B')).toBeTruthy()
    send('task_updated', { taskId: 'here', task: agentTask('here', 'Full'), v1Task: fullTask('here', 'Full') })
    expect(page.getByText('Full in B')).toBeTruthy()
    expect(page.getAllByRole('listitem')).toHaveLength(1)
  })

  // The tab adding a task hears about it too, often before its POST returns: as task_assigned when
  // the task is the person's own, else task_created. The row already on screen becomes that task.
  it.each(['task_assigned', 'task_created'])('never shows a task being added twice, on %s before the POST returns', async type => {
    const page = await openPage()
    act(() => addRow({ ...fullTask('temp-1', 'New'), creatorId: 'user-1' }))
    send(type, { taskId: 'new', task: agentTask('new', 'New'), v1Task: { ...fullTask('new', 'New'), creatorId: 'user-1' } })
    expect(page.getAllByRole('listitem').map(row => row.textContent)).toEqual(['Already here in B', 'New in B'])
  })

  it("keeps the row being added when somebody else's task has the same title", async () => {
    const page = await openPage()
    act(() => addRow({ ...fullTask('temp-1', 'New'), creatorId: 'user-1' }))
    send('task_updated', { taskId: 'theirs', v1Task: { ...fullTask('theirs', 'New'), creatorId: 'user-2' } })
    expect(page.getAllByRole('listitem')).toHaveLength(3)
  })
})
