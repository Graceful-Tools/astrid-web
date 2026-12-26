/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-710 — the project view on the web (the web half of ADEV-709). A project opens in list or
 * board, sorted by List it is one section (or lane) per list, rows carry core's list chips, the
 * default list is marked, and a task added lands in the list core says (spec rule 7).
 *
 * Asked of the real astrid-core build vendored in packages/astrid-rules, not a stand-in.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Task, TaskList } from '@/types/task'

vi.mock('@/contexts/feature-flag-context', () => ({
  useFeatureFlags: () => ({ isEnabled: (key: string) => key === 'project_mode' }),
}))
vi.mock('@/lib/brand/capabilities', () => ({ CAPABILITIES: { projectMode: true } }))

const projects = vi.hoisted(() => [
  { id: 'p1', name: 'Astrid', customStates: [], lists: [{ id: 'web' }, { id: 'ios' }] },
])
vi.mock('@/lib/client-projects', () => ({
  loadProjectsOnce: vi.fn(async () => projects),
  peekLoadedProjects: vi.fn(() => projects),
  subscribeLoadedProjects: vi.fn(() => () => {}),
  __clearLoadedProjectsCache: vi.fn(),
}))

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }))
vi.mock('@/lib/api', () => api)

import { ProjectBoard } from '@/components/projects/ProjectBoard'
import { setProjectViewCore } from '@/lib/project-view'
import { loadCoreRules } from '@/lib/core-rules/wasm'

function list(id: string, name: string, overrides: Partial<TaskList> = {}): TaskList {
  return {
    id,
    name,
    color: '#000',
    ownerId: 'u1',
    privacy: 'PRIVATE',
    listType: 'regular',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as TaskList
}

// The older list, so it is drawn first (ADEV-1277).
const web = list('web', 'Web', { projectId: 'p1', createdAt: new Date('2026-01-01') })
const ios = list('ios', 'iOS', { projectId: 'p1' })
const lists = [web, ios]

function task(id: string, inLists: TaskList[]): Task {
  return {
    id,
    title: `Task ${id}`,
    completed: false,
    priority: 0,
    statusRole: 'ready',
    lists: inLists,
    listIds: inLists.map(l => l.id),
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as Task
}

const tasks = [task('a', [web]), task('b', [ios, web]), task('c', [ios])]

const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body }) as Response

function renderBoard(overrides: Record<string, unknown> = {}) {
  const onCreateTask = vi.fn(async () => 'new-id')
  render(
    <ProjectBoard
      projectId="p1"
      projectName="Astrid"
      lists={lists}
      allTasks={tasks}
      currentUser={{ id: 'u1' } as never}
      onUpdateTask={vi.fn()}
      onCreateTask={onCreateTask}
      {...overrides}
    />,
  )
  return { onCreateTask }
}

beforeEach(() => {
  api.apiGet.mockReset()
  api.apiPut.mockReset()
  api.apiPut.mockResolvedValue(jsonResponse({}))
  const core = loadCoreRules()
  if (!core) throw new Error('packages/astrid-rules did not load')
  setProjectViewCore(core.runJson)
})
afterEach(() => setProjectViewCore(null))

describe('the project view (ADEV-710)', () => {
  it('lists the project sorted by List as a section per list, with core\'s chips (ADEV-710)', async () => {
    api.apiGet.mockResolvedValue(jsonResponse({ listIds: null, view: { viewMode: 'list', sortBy: 'list' } }))
    renderBoard()
    const iosSection = await screen.findByTestId('project-list-section-ios')
    // A task in two lists is in both sections, and a section drops its own list's chip.
    expect(within(iosSection).getByTestId('project-list-row-b')).toHaveTextContent('Web')
    expect(within(iosSection).getByTestId('project-list-row-b')).not.toHaveTextContent('iOS')
    expect(within(screen.getByTestId('project-list-section-web')).getByTestId('project-list-row-b')).toBeInTheDocument()
    expect(screen.queryByTestId('project-board-scroller')).toBeNull()
  })

  it('switches between list and board and saves the choice (ADEV-710)', async () => {
    api.apiGet.mockResolvedValue(jsonResponse({ listIds: null }))
    renderBoard()
    // Wide screens open on the lane board: board sorted by List.
    expect(await screen.findByTestId('project-board-row-web')).toBeInTheDocument()
    // The list header's own toggle since ADEV-832.
    await userEvent.click(screen.getByTestId('header-list-board-toggle'))
    await userEvent.click(await screen.findByTestId('header-view-option-list'))
    expect(await screen.findByTestId('project-list-view')).toBeInTheDocument()
    expect(api.apiPut).toHaveBeenCalledWith('/api/v1/projects/p1/board-rows', { viewMode: 'list' })
  })

  it('draws a board sorted by another order as one board for the project (ADEV-710)', async () => {
    api.apiGet.mockResolvedValue(jsonResponse({ listIds: null, view: { viewMode: 'board', sortBy: 'priority' } }))
    renderBoard()
    const flat = await screen.findByTestId('project-board-flat')
    // A task in two lists is one card on the flat board.
    expect(within(flat).getAllByText('Task b')).toHaveLength(1)
    expect(screen.queryByTestId('project-board-row-web')).toBeNull()
  })

  it('marks the default list and saves the one the person picks (ADEV-710)', async () => {
    api.apiGet.mockResolvedValue(jsonResponse({ listIds: null, view: { viewMode: 'list', sortBy: 'list' } }))
    renderBoard()
    const section = await screen.findByTestId('project-list-section-ios')
    expect(within(screen.getByTestId('project-list-section-web')).getByTestId('project-default-list-on')).toBeInTheDocument()
    fireEvent.click(within(section).getByTestId('project-default-list-off'))
    expect(api.apiPut).toHaveBeenCalledWith('/api/v1/projects/p1/board-rows', { defaultListId: 'ios' })
  })

  it('adds a task to the default list, and to the one list the view is filtered to (ADEV-710)', async () => {
    api.apiGet.mockResolvedValue(jsonResponse({ listIds: null, view: { viewMode: 'list', sortBy: 'list' } }))
    const first = renderBoard()
    const input = await composerInput()
    fireEvent.change(input, { target: { value: 'Ship it' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(first.onCreateTask).toHaveBeenCalledWith('Ship it', expect.objectContaining({ listIds: ['web'] })))
  })

  it('a view filtered to one list sends a new task there (ADEV-710)', async () => {
    api.apiGet.mockResolvedValue(
      jsonResponse({ listIds: null, view: { viewMode: 'list', sortBy: 'list', filterInLists: 'list:ios' } }),
    )
    const { onCreateTask } = renderBoard()
    const input = await composerInput()
    // Filtered to iOS: a task only in Web is gone, and the new task goes to iOS.
    await waitFor(() => expect(screen.queryByTestId('project-list-row-a')).toBeNull())
    fireEvent.change(input, { target: { value: 'Fix sync' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(onCreateTask).toHaveBeenCalledWith('Fix sync', expect.objectContaining({ listIds: ['ios'] })))
  })
})

/** The project's add-task box: the list's own one (ADEV-822). */
async function composerInput(): Promise<HTMLElement> {
  const composer = await screen.findByTestId('project-list-composer')
  return within(composer).getByRole('textbox')
}

describe('the project list view is the list view (ADEV-822)', () => {
  it('draws each task as the list draws its rows, with every list it is in (ADEV-822)', async () => {
    api.apiGet.mockResolvedValue(jsonResponse({ listIds: null, view: { viewMode: 'list', sortBy: 'priority' } }))
    renderBoard()
    const row = await screen.findByTestId('project-list-row-b')
    // The list's own row (TaskRow): its card, not a bespoke one.
    expect(row.querySelector('[data-task-id="b"].task-row')).not.toBeNull()
    // Flat, no list is the view's own, so the row names both of its lists.
    expect(row).toHaveTextContent('Web')
    expect(row).toHaveTextContent('iOS')
  })

  it('adds tasks with the list\'s own add-task box, no separate list picker (ADEV-822)', async () => {
    api.apiGet.mockResolvedValue(jsonResponse({ listIds: null, view: { viewMode: 'list', sortBy: 'priority' } }))
    const { onCreateTask } = renderBoard()
    const input = await composerInput()
    expect(input.tagName).toBe('TEXTAREA')
    expect(screen.queryByTestId('project-list-composer-list')).toBeNull()
    fireEvent.change(input, { target: { value: 'Ship it' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(onCreateTask).toHaveBeenCalledWith('Ship it', expect.objectContaining({ listIds: ['web'] })))
  })

  it('is never blank while astrid-core cannot answer: the project\'s tasks still show (ADEV-822)', async () => {
    setProjectViewCore(null)
    api.apiGet.mockResolvedValue(jsonResponse({ listIds: null, view: { viewMode: 'list', sortBy: 'priority' } }))
    renderBoard()
    expect(await screen.findByTestId('project-list-row-a')).toBeInTheDocument()
    expect(screen.getByTestId('project-list-row-b')).toHaveTextContent('iOS')
    expect(screen.getByTestId('project-list-row-c')).toBeInTheDocument()
    expect(screen.getAllByTestId(/^project-list-row-b$/)).toHaveLength(1)
    expect(await composerInput()).toBeInTheDocument()
  })
})
