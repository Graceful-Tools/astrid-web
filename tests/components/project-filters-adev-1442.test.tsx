/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1442 — a project's Sort & Filters offers every filter a list's does, drawn by the same rows,
 * saved with the person's project view, and applied to its list view, its flat board and its lanes.
 *
 * Asked of the real astrid-core build vendored in packages/astrid-rules, not a stand-in.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import type { Task, TaskList, User } from '@/types/task'

vi.mock('@/contexts/feature-flag-context', () => ({
  useFeatureFlags: () => ({ isEnabled: (key: string) => key === 'project_mode' }),
}))
vi.mock('@/lib/brand/capabilities', () => ({ CAPABILITIES: { projectMode: true } }))

const projects = vi.hoisted(() => [
  { id: 'p1', name: 'Astrid', customStates: [{ role: 'custom-review', name: 'Review', order: 0 }], lists: [{ id: 'web' }, { id: 'ios' }] },
])
vi.mock('@/lib/client-projects', () => ({
  loadProjectsOnce: vi.fn(async () => projects),
  peekLoadedProjects: vi.fn(() => projects),
  subscribeLoadedProjects: vi.fn(() => () => {}),
  updateLoadedProject: vi.fn(),
  __clearLoadedProjectsCache: vi.fn(),
}))

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn(), apiPatch: vi.fn() }))
vi.mock('@/lib/api', () => api)

// Radix Select cannot be opened in jsdom; a native <select> with the same values can be driven.
vi.mock('@/components/ui/select', async () => {
  const ReactModule = await import('react')
  const Ctx = ReactModule.createContext<{ value?: string; onValueChange?: (value: string) => void }>({})
  const Pass = ({ children }: { children?: React.ReactNode }) => <>{children}</>
  return {
    Select: ({ value, onValueChange, children }: { value?: string; onValueChange?: (value: string) => void; children?: React.ReactNode }) => (
      <Ctx.Provider value={{ value, onValueChange }}>{children}</Ctx.Provider>
    ),
    SelectTrigger: () => null,
    SelectValue: () => null,
    SelectContent: ({ children }: { children?: React.ReactNode }) => {
      const select = ReactModule.useContext(Ctx)
      return (
        <select value={select.value} onChange={event => select.onValueChange?.(event.target.value)}>
          {children}
        </select>
      )
    },
    SelectItem: ({ value, children }: { value: string; children?: React.ReactNode }) => <option value={value}>{children}</option>,
    SelectGroup: Pass,
    SelectLabel: Pass,
    SelectSeparator: () => null,
  }
})

import { ListSortAndFilters } from '@/components/list-sort-and-filters'
import { ProjectBoard } from '@/components/projects/ProjectBoard'
import { setProjectViewCore } from '@/lib/project-view'
import { loadCoreRules } from '@/lib/core-rules/wasm'

const me = { id: 'u1', name: 'Jo', email: 'jo@example.com' } as User
const sam = { id: 'u2', name: 'Sam', email: 'sam@example.com' } as User

function list(id: string, name: string, overrides: Partial<TaskList> = {}): TaskList {
  return {
    id,
    name,
    color: '#000',
    ownerId: 'u1',
    owner: me,
    privacy: 'PRIVATE',
    listType: 'regular',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  } as TaskList
}

const web = list('web', 'Web', { projectId: 'p1' })
const ios = list('ios', 'iOS', {
  projectId: 'p1',
  createdAt: new Date(1),
  listMembers: [{ id: 'm1', listId: 'ios', userId: 'u2', role: 'member', user: sam }],
} as unknown as Partial<TaskList>)
const lists = [web, ios]

function task(id: string, inLists: TaskList[], overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: `Task ${id}`,
    completed: false,
    priority: 0,
    statusRole: 'ready',
    repeating: 'never',
    assigneeId: 'u1',
    creatorId: 'u1',
    lists: inLists,
    listIds: inLists.map(l => l.id),
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  } as unknown as Task
}

// `keep` passes every filter below; `drop` fails each of them.
const keep = task('keep', [web], { priority: 3, assigneeId: 'u2', creatorId: 'u2', repeating: 'daily', dueDateTime: new Date(0) } as Partial<Task>)
const drop = task('drop', [web])

const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body }) as Response
const VIEW_URL = '/api/v1/projects/p1/board-rows'

function renderProject(view: Record<string, unknown> = {}, tasks: Task[] = [keep, drop]) {
  api.apiGet.mockResolvedValue(jsonResponse({ listIds: null, view }))
  render(
    <ProjectBoard
      projectId="p1"
      projectName="Astrid"
      lists={lists}
      allTasks={tasks}
      currentUser={me}
      onUpdateTask={vi.fn()}
      onCreateTask={vi.fn(async () => 'new-id')}
    />,
  )
}

async function openSheet() {
  fireEvent.click(await screen.findByTestId('list-sort-filters-button'))
  await screen.findByTestId('project-sort-by-row')
}

const pick = (testId: string, value: string) =>
  fireEvent.change(within(screen.getByTestId(testId)).getByRole('combobox'), { target: { value } })

const optionValues = (row: HTMLElement) =>
  Array.from(within(row).getByRole('combobox').querySelectorAll('option')).map(option => option.value)

/** Every filter row: its id on a list, the field it saves, and a value that keeps `keep` only. */
const FILTERS = [
  ['priority-filter-row', 'filterPriority', '3'],
  ['due-date-filter-row', 'filterDueDate', 'overdue'],
  ['assignee-filter-row', 'filterAssignee', 'u2'],
  ['assigned-by-filter-row', 'filterAssignedBy', 'not_current_user'],
  ['repeating-filter-row', 'filterRepeating', 'daily'],
] as const

beforeEach(() => {
  api.apiGet.mockReset()
  api.apiPut.mockReset()
  api.apiPut.mockResolvedValue(jsonResponse({}))
  const core = loadCoreRules()
  if (!core) throw new Error('packages/astrid-rules did not load')
  setProjectViewCore(core.runJson)
})
afterEach(() => setProjectViewCore(null))

describe('a project\'s Sort & Filters (ADEV-1442)', () => {
  it('offers the same rows and values as a list\'s panel', async () => {
    renderProject()
    await openSheet()
    const onProject = ['show-tasks-row', ...FILTERS.map(([row]) => row)].map(row => optionValues(screen.getByTestId(`project-${row}`)))
    const panel = render(<ListSortAndFilters list={ios} currentUser={me} onUpdate={vi.fn()} />)
    const onList = ['show-tasks-row', ...FILTERS.map(([row]) => row)].map(row => optionValues(panel.getByTestId(row)))
    expect(onProject).toEqual(onList)
  })

  it.each(FILTERS)('%s saves the pick, narrows the lanes and shows the "Filtered" line', async (row, field, value) => {
    renderProject()
    expect(await screen.findByText('Task drop')).toBeInTheDocument()
    await openSheet()
    pick(`project-${row}`, value)
    expect(api.apiPut).toHaveBeenCalledWith(VIEW_URL, { [field]: value })
    await waitFor(() => expect(screen.queryByText('Task drop')).toBeNull())
    expect(screen.getByText('Task keep')).toBeInTheDocument()
    expect(await screen.findByTestId('filtered-line')).toBeInTheDocument()
  })

  it.each(['list', 'board'])('a saved filter narrows the flat %s view when the project opens', async viewMode => {
    renderProject({ viewMode, sortBy: 'priority', filterPriority: '3' })
    await screen.findByTestId(viewMode === 'list' ? 'project-list-view' : 'project-board-flat')
    expect(await screen.findByText('Task keep')).toBeInTheDocument()
    expect(screen.queryByText('Task drop')).toBeNull()
  })

  it('completion filters the list view, and leaves a board to its Done column as a list does', async () => {
    const done = task('done', [web], { completed: true, completedAt: new Date() } as Partial<Task>)
    renderProject({ viewMode: 'list', sortBy: 'auto' }, [drop, done])
    await screen.findByTestId('project-list-view')
    expect(await screen.findByText('Task done')).toBeInTheDocument()
    await openSheet()
    pick('project-show-tasks-row', 'incomplete')
    expect(api.apiPut).toHaveBeenCalledWith(VIEW_URL, { filterCompletion: 'incomplete' })
    await waitFor(() => expect(screen.queryByText('Task done')).toBeNull())
    expect(screen.getByText('Task drop')).toBeInTheDocument()
  })

  it('keeps finished cards on the lanes when only open tasks are asked for', async () => {
    const done = task('done', [web], { completed: true, completedAt: new Date() } as Partial<Task>)
    renderProject({ filterCompletion: 'incomplete' }, [drop, done])
    expect(await screen.findByText('Task done')).toBeInTheDocument()
    // A board ignores this filter, so the line doesn't claim it either (ADEV-1707).
    expect(screen.queryByTestId('filtered-line')).toBeNull()
    expect(screen.getByText('Task drop')).toBeInTheDocument()
  })

  it('Clear all removes every filter and the sort, in one save', async () => {
    renderProject({ filterPriority: '3', filterAssignee: 'u2' })
    await screen.findByText('Task keep')
    await openSheet()
    fireEvent.click(screen.getByRole('button', { name: /clear all|common\.clearAll/i }))
    expect(api.apiPut).toHaveBeenCalledTimes(1)
    expect(api.apiPut).toHaveBeenCalledWith(VIEW_URL, {
      sortBy: null,
      filterCompletion: null,
      filterPriority: null,
      filterDueDate: null,
      filterAssignee: null,
      filterAssignedBy: null,
      filterHiddenStatuses: null,
      filterRepeating: null,
      filterInLists: null,
    })
    expect(await screen.findByText('Task drop')).toBeInTheDocument()
    expect(screen.queryByTestId('filtered-line')).toBeNull()
  })

  it('narrows the lanes before core has loaded too', async () => {
    setProjectViewCore(null)
    renderProject({ filterPriority: '3' })
    expect(await screen.findByText('Task keep')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Task drop')).toBeNull())
  })
})

describe('"Not me (others)" on a project (ADEV-1714)', () => {
  const nobodys = task('nobodys', [web], { assigneeId: undefined } as Partial<Task>)

  it.each([
    ['the flat list', { viewMode: 'list', sortBy: 'priority' }, true],
    ['the flat board', { viewMode: 'board', sortBy: 'priority' }, true],
    ['the lanes', {}, true],
    ['the lanes before core has loaded', {}, false],
  ])('hides your own tasks and unassigned ones on %s', async (_name, view, ready) => {
    if (!ready) setProjectViewCore(null)
    renderProject({ ...view, filterAssignee: 'not_current_user' }, [keep, drop, nobodys])
    // Core's answer redraws the cards, so the three are read together.
    await waitFor(() => {
      expect(screen.getByText('Task keep')).toBeInTheDocument()
      expect(screen.queryByText('Task drop')).toBeNull()
      expect(screen.queryByText('Task nobodys')).toBeNull()
    })
  })
})

describe('Board state in a project\'s Sort & Filters (ADEV-1443)', () => {
  const waiting = task('waiting', [web], { statusRole: 'waiting' } as Partial<Task>)
  const review = task('review', [ios], { statusRole: 'custom-review' } as Partial<Task>)

  /** Opens the Board state menu of `row` and answers its choices' names. */
  async function openStates(row: string) {
    fireEvent.keyDown(within(screen.getByTestId(row)).getByRole('button'), { key: 'Enter' })
    return (await screen.findAllByRole('menuitemcheckbox')).map(item => item.textContent)
  }

  it('offers the project\'s own states with the built-in ones, as its list\'s panel does', async () => {
    renderProject()
    await openSheet()
    const onProject = await openStates('project-status-filter-row')
    expect(onProject).toContain('Review')
    expect(onProject.length).toBeGreaterThan(4)
    cleanup()
    render(<ListSortAndFilters list={web} currentUser={me} onUpdate={vi.fn()} />)
    expect(await openStates('status-filter-row')).toEqual(onProject)
  })

  it('hiding a state saves it, takes its cards off the lanes and shows the "Filtered" line', async () => {
    renderProject({}, [drop, waiting, review])
    expect(await screen.findByText('Task waiting')).toBeInTheDocument()
    await openSheet()
    await openStates('project-status-filter-row')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Waiting' }))
    expect(api.apiPut).toHaveBeenLastCalledWith(VIEW_URL, { filterHiddenStatuses: 'waiting' })
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Review' }))
    expect(api.apiPut).toHaveBeenLastCalledWith(VIEW_URL, { filterHiddenStatuses: 'waiting,custom-review' })
    await waitFor(() => expect(screen.queryByText('Task waiting')).toBeNull())
    expect(screen.queryByText('Task review')).toBeNull()
    expect(screen.getByText('Task drop')).toBeInTheDocument()
    expect(await screen.findByTestId('filtered-line')).toBeInTheDocument()
  })

  it.each([['core answers', true], ['core has loaded', false]])('hiding Done takes finished cards off the lanes, %s or before (ADEV-1450)', async (_name, ready) => {
    if (!ready) setProjectViewCore(null)
    const done = task('done', [web], { completed: true, completedAt: new Date() } as Partial<Task>)
    renderProject({}, [drop, done])
    expect(await screen.findByText('Task done')).toBeInTheDocument()
    await openSheet()
    await openStates('project-status-filter-row')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Done' }))
    expect(api.apiPut).toHaveBeenLastCalledWith(VIEW_URL, { filterHiddenStatuses: '__done__' })
    await waitFor(() => expect(screen.queryByText('Task done')).toBeNull())
    expect(screen.getByText('Task drop')).toBeInTheDocument()
  })

  it('a hidden Done saved under the board\'s own id hides it too (ADEV-1450)', async () => {
    const done = task('done', [web], { completed: true, completedAt: new Date() } as Partial<Task>)
    renderProject({ filterHiddenStatuses: '__virtual_done__' }, [drop, done])
    await screen.findByTestId('filtered-line')
    await waitFor(() => expect(screen.queryByText('Task done')).toBeNull())
    expect(screen.getByText('Task drop')).toBeInTheDocument()
  })

  it('showing every state again saves null, not an empty string', async () => {
    renderProject({ filterHiddenStatuses: 'waiting' }, [drop, waiting])
    await screen.findByTestId('filtered-line')
    await openSheet()
    await openStates('project-status-filter-row')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Waiting' }))
    expect(api.apiPut).toHaveBeenLastCalledWith(VIEW_URL, { filterHiddenStatuses: null })
    expect(await screen.findByText('Task waiting')).toBeInTheDocument()
  })

  it.each(['list', 'board'])('a saved choice narrows the flat %s view when the project opens', async viewMode => {
    renderProject({ viewMode, sortBy: 'priority', filterHiddenStatuses: 'waiting' }, [drop, waiting])
    await screen.findByTestId(viewMode === 'list' ? 'project-list-view' : 'project-board-flat')
    expect(await screen.findByText('Task drop')).toBeInTheDocument()
    expect(screen.queryByText('Task waiting')).toBeNull()
  })

  it('narrows the lanes before core has loaded too', async () => {
    setProjectViewCore(null)
    renderProject({ filterHiddenStatuses: 'waiting' }, [drop, waiting])
    expect(await screen.findByText('Task drop')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Task waiting')).toBeNull())
  })

  it('a list still saves its own choice on the list', async () => {
    api.apiGet.mockResolvedValue(jsonResponse({}))
    const onUpdate = vi.fn()
    render(<ListSortAndFilters list={{ ...web, filterHiddenStatuses: 'waiting' }} currentUser={me} onUpdate={onUpdate} />)
    await openStates('status-filter-row')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Waiting' }))
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ id: 'web', filterHiddenStatuses: null }))
  })
})
