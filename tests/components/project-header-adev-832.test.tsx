/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-832 — the project view's header is the list header's (ADEV-822 follow-up, Jon: "remove as
 * much of the custom project ui as possible and reuse list ui"). The view switch is the list's
 * List/Board toggle, sort and the list filter live in a Sort & Filters sheet opened by the list's
 * funnel, with List offered as a sort (spec rule 5) and "in lists" limited to the project's lists
 * (rule 4), and the gear is the list's gear. All of it still saves to the person's project view.
 */
import React from 'react'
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
  updateLoadedProject: vi.fn(),
  __clearLoadedProjectsCache: vi.fn(),
}))

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }))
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
const web = list('web', 'Web', { projectId: 'p1', createdAt: new Date(0) })
const ios = list('ios', 'iOS', { projectId: 'p1' })
// A list the person can see that is not one of the project's: "in lists" must not offer it.
const other = list('other', 'Groceries')
const lists = [web, ios, other]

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
  render(
    <ProjectBoard
      projectId="p1"
      projectName="Astrid"
      lists={lists}
      allTasks={tasks}
      currentUser={{ id: 'u1' } as never}
      onUpdateTask={vi.fn()}
      onCreateTask={vi.fn(async () => 'new-id')}
      {...overrides}
    />,
  )
}

async function openSortAndFilters() {
  fireEvent.click(await screen.findByTestId('list-sort-filters-button'))
}

function optionValues(row: HTMLElement): string[] {
  return Array.from(within(row).getByRole('combobox').querySelectorAll('option')).map(option => option.value)
}

beforeEach(() => {
  api.apiGet.mockReset()
  api.apiPut.mockReset()
  api.apiPut.mockResolvedValue(jsonResponse({}))
  api.apiGet.mockResolvedValue(jsonResponse({ listIds: null }))
  const core = loadCoreRules()
  if (!core) throw new Error('packages/astrid-rules did not load')
  setProjectViewCore(core.runJson)
})
afterEach(() => setProjectViewCore(null))

describe('the project header is the list header (ADEV-832)', () => {
  it('has the list header\'s controls and none of the project\'s own (ADEV-832)', async () => {
    renderBoard()
    expect(await screen.findByTestId('project-board-row-web')).toBeInTheDocument()
    expect(screen.getByTestId('header-list-board-toggle')).toBeInTheDocument()
    expect(screen.getByTestId('list-sort-filters-button')).toBeInTheDocument()
    expect(screen.queryByTestId('project-view-switch')).toBeNull()
    expect(screen.queryByTestId('project-view-sort')).toBeNull()
    expect(screen.queryByTestId('project-view-list-filter')).toBeNull()
  })

  it('switches list and board with the list\'s toggle and saves the choice (ADEV-832)', async () => {
    renderBoard()
    await screen.findByTestId('project-board-row-web')
    await userEvent.click(screen.getByTestId('header-list-board-toggle'))
    await userEvent.click(await screen.findByTestId('header-view-option-list'))
    expect(await screen.findByTestId('project-list-view')).toBeInTheDocument()
    expect(api.apiPut).toHaveBeenCalledWith('/api/v1/projects/p1/board-rows', { viewMode: 'list' })
  })

  it('Sort & Filters offers List as a sort, after Auto as core orders it, and saves the sort picked (ADEV-832, ADEV-1450)', async () => {
    renderBoard()
    await openSortAndFilters()
    const sortRow = await screen.findByTestId('project-sort-by-row')
    const values = optionValues(sortRow)
    expect(values.slice(0, 2)).toEqual(['auto', 'list'])
    expect(values).toContain('priority')
    expect(values).not.toContain('policy')
    fireEvent.change(within(sortRow).getByRole('combobox'), { target: { value: 'priority' } })
    expect(api.apiPut).toHaveBeenCalledWith('/api/v1/projects/p1/board-rows', { sortBy: 'priority' })
  })

  it('"in lists" names only the project\'s lists, saves the pick and lights the funnel (ADEV-832)', async () => {
    renderBoard()
    await openSortAndFilters()
    const filterRow = await screen.findByTestId('project-in-lists-row')
    // The list's own any/none values too, as on iOS (ADEV-1442); never a list outside the project.
    // The lists by name, as core orders them (ADEV-1450).
    expect(optionValues(filterRow)).toEqual(['dont_filter', 'in_list', 'not_in_list', 'list:ios', 'list:web'])
    expect(screen.queryByTestId('list-sort-filters-on')).toBeNull()
    fireEvent.change(within(filterRow).getByRole('combobox'), { target: { value: 'list:ios' } })
    expect(api.apiPut).toHaveBeenCalledWith('/api/v1/projects/p1/board-rows', { filterInLists: 'list:ios' })
    expect(await screen.findByTestId('list-sort-filters-on')).toBeInTheDocument()
  })

  it('clearing "in lists" saves no filter (ADEV-832)', async () => {
    api.apiGet.mockResolvedValue(jsonResponse({ listIds: null, view: { filterInLists: 'list:web' } }))
    renderBoard()
    expect(await screen.findByTestId('list-sort-filters-on')).toBeInTheDocument()
    await openSortAndFilters()
    const filterRow = await screen.findByTestId('project-in-lists-row')
    fireEvent.change(within(filterRow).getByRole('combobox'), { target: { value: 'dont_filter' } })
    await waitFor(() => expect(api.apiPut).toHaveBeenCalledWith('/api/v1/projects/p1/board-rows', { filterInLists: null }))
  })

  it('the gear is the list\'s gear (ADEV-832)', async () => {
    renderBoard({ canEditSettings: true })
    const gear = await screen.findByTestId('project-board-settings')
    expect(gear).toHaveAttribute('data-settings-button', 'true')
  })
})
