/**
 * @vitest-environment jsdom
 *
 * ADEV-1330: a public list you don't belong to said it was empty when its own read failed.
 *
 * The real loader (useTaskListState) beside the real empty state, with only the network and the
 * saved data faked. The account's own load is a separate request, and its answer is not the list's.
 */
import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Task } from '@/types/task'
import { scopeTasksToList } from '@/lib/task-list-scope'

const seedFromCache = vi.hoisted(() => vi.fn())
const fetchSyncPayload = vi.hoisted(() => vi.fn())
const readList = vi.hoisted(() => vi.fn())
const toastApi = vi.hoisted(() => ({ toast: vi.fn() }))

vi.mock('@/hooks/use-toast', () => ({ useToast: () => toastApi }))
vi.mock('@/hooks/use-sse-subscription', () => ({
  useTaskSSEEvents: () => undefined,
  useSSESubscription: () => undefined,
}))
vi.mock('@/lib/api', () => ({
  apiGet: async (url: string) => {
    const listId = new URL(url, 'http://test').searchParams.get('listId')
    const tasks = listId ? await readList(listId) : []
    return { ok: true, json: async () => ({ tasks, meta: { total: tasks.length, limit: 1000, offset: 0 } }) }
  },
}))
vi.mock('@/hooks/task-manager/load-from-cache', () => ({ seedFromCache }))
vi.mock('@/hooks/task-manager/sync-fetch', () => ({ fetchSyncPayload }))
vi.mock('@/lib/image-cache', () => ({ preloadUserAvatars: vi.fn() }))
vi.mock('@/lib/sse-manager', () => ({ SSEManager: { onReconnection: () => () => undefined } }))
vi.mock('@/lib/offline-db', () => ({
  OfflinePublicTaskOperations: { getListTasks: async () => [], replaceListTasks: async () => undefined },
}))

import { useTaskListState } from '@/hooks/task-manager/useTaskListState'
import { ListEmptyState } from '@/components/TaskManager/MainContent/ListEmptyState'

const FAILED = "I couldn't load your tasks. Check your connection and try again."
const EMPTY = /Add your first task to get started/
const account = {
  tasks: [], lists: [{ id: 'mine', name: 'Mine' }], deletedTaskIds: [], deletedListIds: [], tasksIsDelta: false, listsIsDelta: false,
}
const publicTask = { id: 'p1', title: 'Public task', lists: [{ id: 'pub-1', name: 'Pub' }] } as unknown as Task

function Harness({ listId = 'pub-1' }: { listId?: string }) {
  const { finalTasks, lists, loadData } = useTaskListState({
    effectiveSession: { user: { id: 'user-1' } },
    selectedListId: listId,
    setSelectedListId: vi.fn(),
    setSelectedTaskId: vi.fn(),
    selectedTaskId: '',
  })
  const currentList = lists.find(list => list.id === listId)
  const shown = scopeTasksToList(finalTasks, listId, currentList, 'user-1')
  return (
    <>
      <button onClick={() => void loadData()}>Refresh</button>
      {shown.length > 0
        ? <ul>{shown.map(task => <li key={task.id}>{task.title}</li>)}</ul>
        : <ListEmptyState selectedListId={listId} lists={lists} />}
    </>
  )
}

const refresh = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })) })

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  seedFromCache.mockResolvedValue({ tasks: [], lists: [], hasData: false })
  fetchSyncPayload.mockResolvedValue(account)
  readList.mockReset().mockResolvedValue([])
})

describe('a public list you do not belong to (ADEV-1330)', () => {
  it('says its tasks could not be loaded when its read fails', async () => {
    readList.mockRejectedValue(new Error('offline'))
    render(<Harness />)

    expect(await screen.findByText(FAILED)).toBeInTheDocument()
    expect(screen.queryByText(EMPTY)).toBeNull()
  })

  it('shows loading while its read is running', async () => {
    readList.mockReturnValue(new Promise(() => undefined))
    render(<Harness />)
    await waitFor(() => expect(readList).toHaveBeenCalled())

    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(screen.queryByText(EMPTY)).toBeNull()
  })

  it('Retry shows loading and reads that list again, not the whole account', async () => {
    readList.mockRejectedValueOnce(new Error('offline'))
    render(<Harness />)
    const retry = await screen.findByRole('button', { name: 'Retry' })

    let answer: (tasks: Task[]) => void = () => undefined
    readList.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    fireEvent.click(retry)
    expect(await screen.findByRole('status')).toBeInTheDocument()

    await act(async () => answer([publicTask]))
    expect(await screen.findByText('Public task')).toBeInTheDocument()
    expect(fetchSyncPayload).toHaveBeenCalledTimes(1)
  })

  it('Retry that fails again says so again', async () => {
    readList.mockRejectedValue(new Error('offline'))
    render(<Harness />)
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(readList).toHaveBeenCalledTimes(2))

    expect(await screen.findByText(FAILED)).toBeInTheDocument()
  })

  it('says it is empty once read, and a later failed read does not take that back', async () => {
    render(<Harness />)
    expect(await screen.findByText(EMPTY)).toBeInTheDocument()

    readList.mockRejectedValue(new Error('offline'))
    await refresh()
    expect(readList).toHaveBeenCalledTimes(2)
    expect(screen.getByText(EMPTY)).toBeInTheDocument()
    expect(screen.queryByText(FAILED)).toBeNull()
  })

  it('keeps showing its tasks when a later read fails', async () => {
    readList.mockResolvedValueOnce([publicTask]).mockRejectedValue(new Error('offline'))
    render(<Harness />)
    expect(await screen.findByText('Public task')).toBeInTheDocument()

    await refresh()
    expect(readList).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Public task')).toBeInTheDocument()
  })

  it('does not say it is empty when a full sync dropped its tasks and reopening it fails (ADEV-1472)', async () => {
    readList.mockResolvedValueOnce([publicTask]).mockRejectedValue(new Error('offline'))
    const { rerender } = render(<Harness />)
    expect(await screen.findByText('Public task')).toBeInTheDocument()

    rerender(<Harness listId="mine" />)
    await refresh()
    rerender(<Harness />)

    expect(await screen.findByText(FAILED)).toBeInTheDocument()
    expect(screen.queryByText(EMPTY)).toBeNull()
  })

  it('answers for itself when only the account could not be loaded', async () => {
    fetchSyncPayload.mockRejectedValue(new Error('offline'))
    render(<Harness />)

    expect(await screen.findByText(EMPTY)).toBeInTheDocument()
  })

  it('Retry loads the account too when that failed as well', async () => {
    fetchSyncPayload.mockRejectedValueOnce(new Error('offline'))
    readList.mockRejectedValueOnce(new Error('offline'))
    render(<Harness />)
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))

    expect(await screen.findByText(EMPTY)).toBeInTheDocument()
    expect(fetchSyncPayload).toHaveBeenCalledTimes(2)
  })

  it('does not leave its failure behind on one of your own lists', async () => {
    readList.mockRejectedValue(new Error('offline'))
    const { rerender } = render(<Harness />)
    expect(await screen.findByText(FAILED)).toBeInTheDocument()

    rerender(<Harness listId="mine" />)
    expect(await screen.findByText(/create your first task/)).toBeInTheDocument()
    expect(screen.queryByText(FAILED)).toBeNull()
  })
})
