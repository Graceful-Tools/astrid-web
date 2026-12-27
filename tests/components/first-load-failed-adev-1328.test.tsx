/**
 * @vitest-environment jsdom
 *
 * ADEV-1328: a first load that failed said "You're all caught up!" to someone who has tasks.
 *
 * The real loader (useTaskListState) beside the real empty states, with only the network and the
 * saved data faked: until a load has succeeded, an empty list or project says the tasks couldn't
 * be loaded and offers Retry.
 */
import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

const seedFromCache = vi.hoisted(() => vi.fn())
const fetchSyncPayload = vi.hoisted(() => vi.fn())
const toastApi = vi.hoisted(() => ({ toast: vi.fn() }))

vi.mock('@/hooks/use-toast', () => ({ useToast: () => toastApi }))
vi.mock('@/hooks/use-sse-subscription', () => ({
  useTaskSSEEvents: () => undefined,
  useSSESubscription: () => undefined,
}))
vi.mock('@/lib/api', () => ({ apiGet: async () => ({ ok: true, json: async () => ({}) }) }))
vi.mock('@/hooks/task-manager/load-from-cache', () => ({ seedFromCache }))
vi.mock('@/hooks/task-manager/sync-fetch', () => ({ fetchSyncPayload }))
vi.mock('@/lib/image-cache', () => ({ preloadUserAvatars: vi.fn() }))
vi.mock('@/lib/sse-manager', () => ({ SSEManager: { onReconnection: () => () => undefined } }))

import { useTaskListState } from '@/hooks/task-manager/useTaskListState'
import { ListEmptyState } from '@/components/TaskManager/MainContent/ListEmptyState'
import { ProjectEmptyState } from '@/components/projects/ProjectEmptyState'

const FAILED = "I couldn't load your tasks. Check your connection and try again."
const CAUGHT_UP = /all caught up/i
const nothing = { tasks: [], lists: [], deletedTaskIds: [], deletedListIds: [], tasksIsDelta: false, listsIsDelta: false }

function Harness({ surface = 'list', userId = 'user-1' }: { surface?: 'list' | 'project'; userId?: string }) {
  const { finalTasks, loadData } = useTaskListState({
    effectiveSession: { user: { id: userId } },
    selectedListId: 'my-tasks',
    setSelectedListId: vi.fn(),
    setSelectedTaskId: vi.fn(),
    selectedTaskId: '',
  })
  if (finalTasks.length > 0) return <ul>{finalTasks.map(task => <li key={task.id}>{task.title}</li>)}</ul>
  return (
    <>
      <button onClick={() => void loadData()}>Refresh</button>
      {surface === 'project'
        ? <ProjectEmptyState listCount={0} />
        : <ListEmptyState selectedListId="my-tasks" isPublic={false} memberCount={0} />}
    </>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  seedFromCache.mockResolvedValue({ tasks: [], lists: [], hasData: false })
  fetchSyncPayload.mockResolvedValue(nothing)
})

describe('an empty screen before the first load has succeeded (ADEV-1328)', () => {
  it.each(['list', 'project'] as const)('says the tasks could not be loaded on an empty %s', async surface => {
    fetchSyncPayload.mockRejectedValue(new Error('offline'))
    render(<Harness surface={surface} />)

    expect(await screen.findByText(FAILED)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.queryByText(CAUGHT_UP)).toBeNull()
    expect(screen.queryByText(/No lists yet/)).toBeNull()
  })

  it('shows loading, not "all caught up", while the first load is running', async () => {
    fetchSyncPayload.mockReturnValue(new Promise(() => undefined))
    render(<Harness />)

    expect(await screen.findByRole('status')).toBeInTheDocument()
    expect(screen.queryByText(CAUGHT_UP)).toBeNull()
  })

  it('Retry shows loading, then the tasks', async () => {
    fetchSyncPayload.mockRejectedValueOnce(new Error('offline'))
    render(<Harness />)
    const retry = await screen.findByRole('button', { name: 'Retry' })

    let answer: (payload: unknown) => void = () => undefined
    fetchSyncPayload.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    fireEvent.click(retry)
    expect(await screen.findByRole('status')).toBeInTheDocument()
    expect(screen.queryByText(FAILED)).toBeNull()

    await act(async () => answer({ ...nothing, tasks: [{ id: 't1', title: 'Buy milk' }] }))
    expect(await screen.findByText('Buy milk')).toBeInTheDocument()
  })

  it('Retry that fails again says so again', async () => {
    fetchSyncPayload.mockRejectedValue(new Error('offline'))
    render(<Harness />)
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(fetchSyncPayload).toHaveBeenCalledTimes(2))

    expect(await screen.findByText(FAILED)).toBeInTheDocument()
  })
})

describe('once the app knows there is nothing (ADEV-1328)', () => {
  it('says "all caught up", and a later failed refresh does not take it back', async () => {
    render(<Harness />)
    expect(await screen.findByText(CAUGHT_UP)).toBeInTheDocument()

    fetchSyncPayload.mockRejectedValue(new Error('offline'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })) })
    expect(fetchSyncPayload).toHaveBeenCalledTimes(2)
    expect(screen.getByText(CAUGHT_UP)).toBeInTheDocument()
    expect(screen.queryByText(FAILED)).toBeNull()
  })

  it('leaves an account with saved data as it was when the server cannot be reached', async () => {
    seedFromCache.mockResolvedValue({ tasks: [], lists: [{ id: 'l1', name: 'Home' }], hasData: true, tasksKnown: true })
    fetchSyncPayload.mockRejectedValue(new Error('offline'))
    render(<Harness />)

    expect(await screen.findByText(CAUGHT_UP)).toBeInTheDocument()
    expect(screen.queryByText(FAILED)).toBeNull()
  })

  it('does not take saved lists for loaded tasks', async () => {
    seedFromCache.mockResolvedValue({ tasks: [], lists: [{ id: 'l1', name: 'Home' }], hasData: true, tasksKnown: false })
    fetchSyncPayload.mockRejectedValue(new Error('offline'))
    render(<Harness />)

    expect(await screen.findByText(FAILED)).toBeInTheDocument()
  })

  it('starts over for another account, whose tasks have not loaded', async () => {
    const { rerender } = render(<Harness />)
    expect(await screen.findByText(CAUGHT_UP)).toBeInTheDocument()

    fetchSyncPayload.mockRejectedValue(new Error('offline'))
    rerender(<Harness userId="user-2" />)
    expect(await screen.findByText(FAILED)).toBeInTheDocument()
  })
})
