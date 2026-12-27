/**
 * @vitest-environment jsdom
 *
 * ADEV-1332: a board whose tasks failed to load drew every column as simply empty.
 *
 * The real loader (useTaskListState) beside the real boards, with only the network and the saved
 * data faked: until a load has succeeded, a board with no cards shows loading, then one message
 * with Retry, never one per column.
 */
import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { buildTaskList } from '../fixtures/domain'

const seedFromCache = vi.hoisted(() => vi.fn())
const fetchSyncPayload = vi.hoisted(() => vi.fn())
const toastApi = vi.hoisted(() => ({ toast: vi.fn() }))

vi.mock('@/hooks/use-toast', () => ({ useToast: () => toastApi }))
vi.mock('@/hooks/use-sse-subscription', () => ({
  useTaskSSEEvents: () => undefined,
  useSSESubscription: () => undefined,
}))
vi.mock('@/lib/api', () => ({
  apiGet: async () => ({ ok: true, json: async () => ({}) }),
  apiPut: async () => ({ ok: true, json: async () => ({}) }),
}))
vi.mock('@/hooks/task-manager/load-from-cache', () => ({ seedFromCache }))
vi.mock('@/hooks/task-manager/sync-fetch', () => ({ fetchSyncPayload }))
vi.mock('@/lib/image-cache', () => ({ preloadUserAvatars: vi.fn() }))
vi.mock('@/lib/sse-manager', () => ({ SSEManager: { onReconnection: () => () => undefined } }))
vi.mock('@/components/task-row-content', () => ({
  TaskRowContent: ({ task }: { task: { title: string } }) => <span>{task.title}</span>,
}))

import { useTaskListState } from '@/hooks/task-manager/useTaskListState'
import { ProjectStatusBoard } from '@/components/project-status-board'
import { ProjectBoard } from '@/components/projects/ProjectBoard'

const FAILED = "I couldn't load your tasks. Check your connection and try again."
const list = buildTaskList({ id: 'web', name: 'Web', projectId: 'p1', listType: 'regular' })
const milk = { id: 't1', title: 'Buy milk', completed: false, priority: 0, statusRole: 'ready', lists: [list], createdAt: new Date(), updatedAt: new Date() }
const nothing = { tasks: [], lists: [list], deletedTaskIds: [], deletedListIds: [], tasksIsDelta: false, listsIsDelta: false }

type Surface = 'list board' | 'project board'
const COLUMN = { 'list board': 'status-column-ready', 'project board': 'project-board-cell-web-ready' }

function Harness({ surface, isOneColumn = false }: { surface: Surface; isOneColumn?: boolean }) {
  const { finalTasks, lists, loadData } = useTaskListState({
    effectiveSession: { user: { id: 'user-1' } },
    selectedListId: 'web',
    setSelectedListId: vi.fn(),
    setSelectedTaskId: vi.fn(),
    selectedTaskId: '',
  })
  const shared = { lists, allTasks: finalTasks, isOneColumn, onUpdateTask: vi.fn(), onCreateTask: vi.fn(async () => null) }
  return (
    <>
      <button onClick={() => void loadData()}>Refresh</button>
      {surface === 'list board'
        ? <ProjectStatusBoard selectedListId="web" {...shared} />
        : <ProjectBoard projectId="p1" projectName="Astrid" {...shared} />}
    </>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  // The lists are saved on the device and the tasks are not, so the board has columns to draw.
  seedFromCache.mockResolvedValue({ tasks: [], lists: [list], hasData: true, tasksKnown: false })
  fetchSyncPayload.mockReset().mockResolvedValue(nothing)
})

describe.each<Surface>(['list board', 'project board'])('a %s before the first load has succeeded (ADEV-1332)', surface => {
  it('says once that the tasks could not be loaded, in place of its empty columns', async () => {
    fetchSyncPayload.mockRejectedValue(new Error('offline'))
    render(<Harness surface={surface} />)

    expect(await screen.findAllByText(FAILED)).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1)
    expect(screen.getAllByTestId('empty-state')).toHaveLength(1)
    expect(screen.queryByTestId(COLUMN[surface])).toBeNull()
  })

  it('says so when the lists could not be loaded either', async () => {
    seedFromCache.mockResolvedValue({ tasks: [], lists: [], hasData: false })
    fetchSyncPayload.mockRejectedValue(new Error('offline'))
    render(<Harness surface={surface} />)

    expect(await screen.findAllByText(FAILED)).toHaveLength(1)
  })

  it('shows loading, not empty columns, while the first load is running', async () => {
    fetchSyncPayload.mockReturnValue(new Promise(() => undefined))
    render(<Harness surface={surface} />)

    expect(await screen.findAllByRole('status', { name: 'Loading...' })).toHaveLength(1)
    await act(async () => undefined)
    expect(screen.queryByTestId('empty-state')).toBeNull()
    expect(screen.queryByTestId(COLUMN[surface])).toBeNull()
  })

  it('Retry shows loading, then the board with its cards', async () => {
    fetchSyncPayload.mockRejectedValueOnce(new Error('offline'))
    render(<Harness surface={surface} />)
    const retry = await screen.findByRole('button', { name: 'Retry' })

    let answer: (payload: unknown) => void = () => undefined
    fetchSyncPayload.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    fireEvent.click(retry)
    expect(await screen.findByRole('status', { name: 'Loading...' })).toBeInTheDocument()

    await act(async () => answer({ ...nothing, tasks: [milk] }))
    expect(await screen.findByTestId(COLUMN[surface])).toHaveTextContent('Buy milk')
  })

  it('draws its empty columns once it knows there is nothing, and a failed refresh keeps them', async () => {
    render(<Harness surface={surface} />)
    expect(await screen.findByTestId(COLUMN[surface])).toBeInTheDocument()

    fetchSyncPayload.mockRejectedValue(new Error('offline'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })) })
    expect(fetchSyncPayload).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId(COLUMN[surface])).toBeInTheDocument()
    expect(screen.queryByText(FAILED)).toBeNull()
  })

  it('keeps showing saved cards when the server cannot be reached', async () => {
    seedFromCache.mockResolvedValue({ tasks: [milk], lists: [list], hasData: true, tasksKnown: true })
    fetchSyncPayload.mockRejectedValue(new Error('offline'))
    render(<Harness surface={surface} />)

    expect(await screen.findByTestId(COLUMN[surface])).toHaveTextContent('Buy milk')
    expect(screen.queryByText(FAILED)).toBeNull()
  })
})

describe('a phone board that had to wait for its tasks (ADEV-1332)', () => {
  it('still opens on Inbox, not on Waiting (ADEV-132)', async () => {
    const scrolledTo: Array<string | undefined> = []
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: HTMLElement) { scrolledTo.push(this.dataset.columnKind) }
    try {
      let answer: (payload: unknown) => void = () => undefined
      fetchSyncPayload.mockReturnValue(new Promise(resolve => { answer = resolve }))
      render(<Harness surface="list board" isOneColumn />)
      await screen.findByRole('status', { name: 'Loading...' })
      expect(scrolledTo).toEqual([])

      await act(async () => answer(nothing))
      expect(await screen.findByTestId('status-column-ready')).toBeInTheDocument()
      expect(scrolledTo).toEqual(['inbox'])
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })
})
