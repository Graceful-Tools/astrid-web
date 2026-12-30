/**
 * @vitest-environment jsdom
 *
 * ADEV-1472: every list and board takes loading, failed, empty, filtered or ready from one shared
 * answer (`useSurfaceState`).
 *
 * The real loader (useTaskListState) and the real search beside the real surfaces, with only the
 * network and the saved data faked. The project's boards ask the vendored astrid-core build.
 *
 * ADEV-1519: a list whose tasks a filter or a search hides says "No matching tasks!", and one with
 * no tasks keeps its own words, whatever filter is on.
 */
import path from 'node:path'
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Task, TaskList, User } from '@/types/task'

const seedFromCache = vi.hoisted(() => vi.fn())
const fetchSyncPayload = vi.hoisted(() => vi.fn())
const readList = vi.hoisted(() => vi.fn())
const readSearch = vi.hoisted(() => vi.fn())
const savedView = vi.hoisted(() => ({ current: {} as Record<string, unknown> }))
const toastApi = vi.hoisted(() => ({ toast: vi.fn() }))

vi.mock('@/hooks/use-toast', () => ({ useToast: () => toastApi }))
vi.mock('@/hooks/use-sse-subscription', () => ({
  useTaskSSEEvents: () => undefined,
  useSSESubscription: () => undefined,
}))
vi.mock('@/lib/api', () => ({
  apiPut: async () => ({ ok: true, json: async () => ({}) }),
  apiGet: async (url: string) => {
    const json = (body: unknown) => ({ ok: true, json: async () => body })
    if (url.includes('/board-rows')) return json({ listIds: null, view: savedView.current })
    if (url.startsWith('/api/v1/search')) return json({ tasks: await readSearch(), nextCursor: null })
    const listId = new URL(url, 'http://test').searchParams.get('listId')
    if (!listId) return json({})
    const tasks = await readList(listId)
    return json({ tasks, meta: { total: tasks.length, limit: 1000, offset: 0 } })
  },
}))
vi.mock('@/hooks/task-manager/load-from-cache', () => ({ seedFromCache }))
vi.mock('@/hooks/task-manager/sync-fetch', () => ({ fetchSyncPayload }))
vi.mock('@/lib/image-cache', () => ({ preloadUserAvatars: vi.fn() }))
vi.mock('@/lib/sse-manager', () => ({ SSEManager: { onReconnection: () => () => undefined } }))
vi.mock('@/lib/offline-db', () => ({
  OfflinePublicTaskOperations: { getListTasks: async () => [], replaceListTasks: async () => undefined },
}))
vi.mock('@/components/task-row-content', () => ({
  TaskRowContent: ({ task }: { task: { title: string } }) => <span>{task.title}</span>,
}))

import { ListEmptyState } from '@/components/TaskManager/MainContent/ListEmptyState'
import { ProjectStatusBoard } from '@/components/project-status-board'
import { ProjectBoard } from '@/components/projects/ProjectBoard'
import { useTaskListState } from '@/hooks/task-manager/useTaskListState'
import { useTaskSearch } from '@/hooks/use-task-search'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { setEmptyStateCore } from '@/lib/empty-state-rule'
import { setProjectViewCore } from '@/lib/project-view'
import { scopeTasksToList } from '@/lib/task-list-scope'

const core = loadCoreRulesFrom(path.join(process.cwd(), 'packages', 'astrid-rules'))
const me = { id: 'user-1', name: 'Jo', email: 'jo@example.com' } as User
const FAILED = "I couldn't load your tasks. Check your connection and try again."
const NO_MATCH = 'No matching tasks! Try changing your filters or search.'

const list = (id: string, extra: Partial<TaskList> = {}) => ({
  id, name: id, color: '#000', ownerId: 'user-1', owner: me, privacy: 'PRIVATE', listType: 'regular',
  projectId: 'p1', createdAt: new Date(0), updatedAt: new Date(0), ...extra,
}) as unknown as TaskList
const web = list('web')
const pub = list('pub', { ownerId: 'owner', owner: { id: 'owner' } as User, privacy: 'PUBLIC', projectId: 'p2' })
const milk = (inList: TaskList) => ({
  id: 'milk', title: 'Buy milk', completed: false, priority: 1, statusRole: 'ready', repeating: 'never',
  assigneeId: 'user-1', creatorId: 'user-1', lists: [inList], listIds: [inList.id],
  createdAt: new Date(0), updatedAt: new Date(0),
}) as unknown as Task

type Surface = 'list' | 'search' | 'public list' | 'list board' | 'public board' | 'project list' | 'project board, flat' | 'project board, grouped'
const ACCOUNT: Surface[] = ['list', 'list board', 'project list', 'project board, flat', 'project board, grouped']
const PUBLIC: Surface[] = ['public list', 'public board']
const PROJECT_VIEW: Partial<Record<Surface, Record<string, unknown>>> = {
  'project list': { viewMode: 'list' },
  'project board, flat': { viewMode: 'board', sortBy: 'priority' },
  'project board, grouped': { viewMode: 'board' },
}
const isPublic = (surface: Surface) => PUBLIC.includes(surface)

/** `filterOn` leaves only the highest priority, which the one task does not have. */
function Harness({ surface, filterOn = false }: { surface: Surface; filterOn?: boolean }) {
  const listId = isPublic(surface) ? 'pub' : 'web'
  const { finalTasks, lists, loadData } = useTaskListState({
    effectiveSession: { user: me },
    selectedListId: listId,
    setSelectedListId: vi.fn(),
    setSelectedTaskId: vi.fn(),
    selectedTaskId: '',
  })
  const query = surface === 'search' ? 'milk' : ''
  const { taskIds } = useTaskSearch(query, 0)
  const priority = filterOn ? [3] : []
  const shared = { lists, allTasks: finalTasks, currentUser: me, onUpdateTask: vi.fn(), onCreateTask: vi.fn(async () => null) }

  let view: React.ReactNode
  if (surface in PROJECT_VIEW) {
    view = <ProjectBoard projectId="p1" projectName="Astrid" {...shared} />
  } else if (surface.endsWith('board')) {
    view = (
      <ProjectStatusBoard
        {...shared} selectedListId={listId} openList={isPublic(surface) ? pub : null}
        liveFilters={{ priority, assignee: [], dueDate: 'all' }}
      />
    )
  } else {
    const inView = query
      ? finalTasks.filter(task => taskIds.includes(task.id))
      : scopeTasksToList(finalTasks, listId, lists.find(item => item.id === listId), me.id)
    const rows = inView.filter(task => !priority.length || priority.includes(task.priority))
    view = rows.length
      ? <ul>{rows.map(task => <li key={task.id}>{task.title}</li>)}</ul>
      : (
        <ListEmptyState
          selectedListId={listId} lists={lists} search={query}
          filterOn={filterOn} completion="default" tasks={finalTasks} currentUserId={me.id}
        />
      )
  }
  return <><button onClick={() => void loadData()}>Refresh</button>{view}</>
}

/** What core was last asked to say about an empty list or project. */
let asked: { filtered?: boolean } | null = null

function open(surface: Surface, filterOn = false) {
  savedView.current = { ...PROJECT_VIEW[surface], ...(filterOn ? { filterPriority: '3' } : {}) }
  return render(<Harness surface={surface} filterOn={filterOn} />)
}

/** The state a surface with no tasks settles on: a board says it on itself, a list by what it asks core. */
async function settled(surface: Surface): Promise<string | undefined | null> {
  if (surface.includes('board')) {
    await waitFor(() => expect(document.querySelector('[data-column-index]')).not.toBeNull())
    return document.querySelector('[data-surface-state]')?.getAttribute('data-surface-state')
  }
  await waitFor(() => expect(screen.getByTestId('empty-state')).toBeInTheDocument())
  return asked?.filtered ? 'filtered' : 'empty'
}

const never = () => new Promise(() => undefined)
const offline = () => Promise.reject(new Error('offline'))
const account = (tasks: Task[] = []) => ({
  tasks, lists: [web], deletedTaskIds: [], deletedListIds: [], tasksIsDelta: false, listsIsDelta: false,
})
/** Makes the read this surface waits for answer with `tasks` (once `after` is done), fail or hang. */
function reads(surface: Surface, answer: Task[] | 'fails' | 'hangs', after: Promise<void> = Promise.resolve()) {
  const run = (body: unknown) => () => (answer === 'fails' ? offline() : answer === 'hangs' ? never() : after.then(() => body))
  if (isPublic(surface)) readList.mockImplementation(run(answer))
  else if (surface === 'search') readSearch.mockImplementation(run(answer))
  else fetchSyncPayload.mockImplementation(run(account(answer as Task[])))
}
const readOf = (surface: Surface) => (isPublic(surface) ? readList : surface === 'search' ? readSearch : fetchSyncPayload)
const taskFor = (surface: Surface) => milk(isPublic(surface) ? pub : web)
const refresh = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })) })

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  asked = null
  setProjectViewCore(core.runJson)
  setEmptyStateCore(request => {
    asked = JSON.parse(request)
    return core.runJson(request)
  })
  seedFromCache.mockResolvedValue({ tasks: [], lists: [web], hasData: true, tasksKnown: false })
  fetchSyncPayload.mockImplementation(async () => account([milk(web)]))
  readList.mockImplementation(async () => [])
  readSearch.mockImplementation(async () => [])
})
afterEach(() => {
  setProjectViewCore(null)
  setEmptyStateCore(null)
})

describe.each<Surface>([...ACCOUNT, ...PUBLIC, 'search'])('the states of a %s (ADEV-1472)', surface => {
  it('loading: says so while its read is running, and not that it is empty', async () => {
    reads(surface, 'hangs')
    open(surface)
    await waitFor(() => expect(readOf(surface)).toHaveBeenCalled())
    await act(async () => undefined)

    expect(screen.getAllByRole('status', { name: 'Loading...' })).toHaveLength(1)
    expect(screen.queryByTestId('empty-state')).toBeNull()
  })

  it('failed: says so once, and Retry repeats the read that failed and no other', async () => {
    reads(surface, 'fails')
    open(surface)
    expect(await screen.findAllByText(FAILED)).toHaveLength(1)
    expect(screen.getAllByTestId('empty-state')).toHaveLength(1)

    const calls = () => [fetchSyncPayload, readList, readSearch].map(read => read.mock.calls.length)
    const before = calls()
    // The answer the search looks through is the account's, already loaded.
    let answer = () => {}
    reads(surface, surface === 'search' ? [{ id: 'milk' } as Task] : [taskFor(surface)], new Promise<void>(resolve => { answer = resolve }))
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    // Waited for, with the read held open: a click between React's paint and its effects starts the
    // load at once but is drawn a moment later (ADEV-1532).
    expect(await screen.findByRole('status', { name: 'Loading...' })).toBeInTheDocument()
    answer()

    // A flat board draws its rows until core has its saved view, so the card is looked for afresh.
    await waitFor(() => expect(screen.getByText('Buy milk')).toBeInTheDocument())
    expect(screen.queryByText(FAILED)).toBeNull()
    expect(calls().map((count, index) => count - before[index])).toEqual(
      [fetchSyncPayload, readList, readSearch].map(read => (read === readOf(surface) ? 1 : 0)),
    )
  })

  it('failed: Retry works from the instant it is drawn (ADEV-1532)', async () => {
    reads(surface, 'fails')
    const clicked = new Promise<void>(resolve => {
      const observer = new MutationObserver(() => {
        const retry = screen.queryByRole('button', { name: 'Retry' })
        if (!retry) return
        observer.disconnect()
        reads(surface, 'hangs')
        fireEvent.click(retry)
        resolve()
      })
      observer.observe(document.body, { childList: true, subtree: true })
    })
    open(surface)
    await clicked

    expect(await screen.findByRole('status', { name: 'Loading...' })).toBeInTheDocument()
    expect(screen.queryByText(FAILED)).toBeNull()
  })

  it('no tasks: a search that found nothing is filtered, anything else is empty', async () => {
    reads(surface, [])
    open(surface)
    expect(await settled(surface)).toBe(surface === 'search' ? 'filtered' : 'empty')
    expect(screen.queryAllByText(NO_MATCH)).toHaveLength(surface === 'search' ? 1 : 0)
    expect(screen.queryByText(FAILED)).toBeNull()
    expect(screen.queryByRole('status', { name: 'Loading...' })).toBeNull()
  })

  it.runIf(surface !== 'search')('no tasks with a filter on: still empty, because the filter hides nothing (ADEV-1519)', async () => {
    reads(surface, [])
    open(surface, true)
    expect(await settled(surface)).toBe('empty')
    expect(screen.queryByText(NO_MATCH)).toBeNull()
  })

  it.runIf(surface !== 'search')('filtered: knows a filter is on when it hides every task', async () => {
    reads(surface, [taskFor(surface)])
    open(surface, true)
    expect(await settled(surface)).toBe('filtered')
    expect(screen.queryByText('Buy milk')).toBeNull()
    // A board keeps its columns, each with its own words.
    expect(screen.queryAllByText(NO_MATCH)).toHaveLength(surface.includes('board') ? 0 : 1)
  })

  it('ready: a failed refresh leaves the tasks on screen', async () => {
    reads(surface, surface === 'search' ? [{ id: 'milk' } as Task] : [taskFor(surface)])
    open(surface)
    // A flat board draws its rows until core has its saved view, so the card is looked for afresh.
    await waitFor(() => expect(screen.getByText('Buy milk')).toBeInTheDocument())

    fetchSyncPayload.mockImplementation(offline)
    readList.mockImplementation(offline)
    await refresh()

    expect(fetchSyncPayload).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Buy milk')).toBeInTheDocument()
    expect(screen.queryByText(FAILED)).toBeNull()
  })
})

describe('tasks saved on the device (ADEV-1472)', () => {
  it.each(ACCOUNT)('a %s keeps showing them when the server cannot be reached', async surface => {
    seedFromCache.mockResolvedValue({ tasks: [milk(web)], lists: [web], hasData: true, tasksKnown: true })
    reads(surface, 'fails')
    open(surface)
    await waitFor(() => expect(fetchSyncPayload).toHaveBeenCalled())

    // A flat board draws its rows until core has its saved view, so the card is looked for afresh.
    await waitFor(() => expect(screen.getByText('Buy milk')).toBeInTheDocument())
    expect(screen.queryByText(FAILED)).toBeNull()
  })
})

describe('a search over tasks that have not loaded (ADEV-1472)', () => {
  it('does not say nothing was found, and Retry loads the tasks', async () => {
    fetchSyncPayload.mockImplementation(offline)
    readSearch.mockImplementation(async () => [{ id: 'milk' }])
    open('search')
    expect(await screen.findByText(FAILED)).toBeInTheDocument()

    fetchSyncPayload.mockImplementation(async () => account([milk(web)]))
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    // A flat board draws its rows until core has its saved view, so the card is looked for afresh.
    await waitFor(() => expect(screen.getByText('Buy milk')).toBeInTheDocument())
  })
})
