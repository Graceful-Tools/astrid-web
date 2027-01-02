/**
 * @vitest-environment jsdom
 *
 * ADEV-1707 — the "Filtered" line on a list, a saved filter, My Tasks and a project: it says which
 * filters are on, its words open Sort & Filters, and Clear takes the filters off where that view keeps
 * them, leaving the sort. Asked of the astrid-core build vendored in packages/astrid-rules.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { ListFilteredLine } from '@/components/TaskManager/MainContent/ListFilteredLine'
import { ListSortFiltersButton } from '@/components/TaskManager/MainContent/ListHeaderActions'
import type { ListFilterState } from '@/components/TaskManager/MainContent/list-filter-state'
import { FilteredLine } from '@/components/list-settings/FilteredLine'
import { ListDefaultViewContext } from '@/hooks/list-default-view-context'
import { loadCoreRules } from '@/lib/core-rules/wasm'
import { setProjectViewCore } from '@/lib/project-view'
import { noSavedFilters } from '@/lib/view-filters'
import type { TaskList } from '@/types/task'
import { buildTaskList } from '../fixtures/domain'

beforeEach(() => {
  const core = loadCoreRules()
  if (!core) throw new Error('packages/astrid-rules did not load')
  setProjectViewCore(core.runJson)
})
afterEach(() => setProjectViewCore(null))

const setters = {
  setPriority: vi.fn(), setAssignee: vi.fn(), setDueDate: vi.fn(), setCompleted: vi.fn(), setHiddenStatuses: vi.fn(), setSortBy: vi.fn(),
}
const myTasksChange = vi.fn()

function filterState(filters: Partial<ListFilterState['filters']> = {}, myTasks: Record<string, string | null> = {}): ListFilterState {
  return {
    filters: { search: '', priority: [], assignee: [], dueDate: 'all', completed: 'default', hiddenStatuses: [], sortBy: 'priority', ...filters },
    ...setters,
    hasActiveFilters: false,
    clearAllFilters: vi.fn(),
    myTasks: { values: { ...noSavedFilters(), ...myTasks }, onChange: myTasksChange },
  } as unknown as ListFilterState
}

const onListUpdate = vi.fn(async () => {})
const onOpenSettings = vi.fn()
const onOpenSortFilters = vi.fn()
const onDefaultView = vi.fn(async () => {})
beforeEach(() => vi.clearAllMocks())

function renderList(selectedListId: string, state: ListFilterState, lists: TaskList[] = [], boardMode = false) {
  render(
    <ListDefaultViewContext.Provider value={onDefaultView}>
      <ListFilteredLine
        selectedListId={selectedListId} lists={lists} filterState={state} boardMode={boardMode} isOneColumn={false} currentUserId="me"
        onListUpdate={onListUpdate} onOpenSettings={onOpenSettings} onOpenSortFilters={onOpenSortFilters}
      />
    </ListDefaultViewContext.Provider>,
  )
}
const words = () => screen.findByTestId('filtered-line-words')
const pressClear = async () => fireEvent.click(await screen.findByTestId('filtered-line-clear'))
/** Long enough for the words to have loaded, were there a line to draw. */
const settled = () => new Promise(resolve => setTimeout(resolve, 50))

describe('the "Filtered" line on a list (ADEV-1707)', () => {
  const list = (overrides: Partial<TaskList> = {}) => buildTaskList({ id: 'l1', name: 'Home', ownerId: 'me', sortBy: 'priority', ...overrides })

  it('names the saved filters, and its words open Sort & Filters', async () => {
    renderList('l1', filterState({ priority: [3], assignee: ['me'] }), [list({ filterPriority: '3', filterAssignee: 'current_user' })])
    expect(await words()).toHaveTextContent('Filtered: Assigned to me, Highest priority')
    expect(await words()).toHaveAccessibleName('Filters are on: Assigned to me and Highest priority.')
    fireEvent.click(await words())
    expect(onOpenSortFilters).toHaveBeenCalledWith('l1')
  })

  it('Clear saves the filters off and leaves the sort', async () => {
    renderList('l1', filterState({ priority: [3] }), [list({ filterPriority: '3' })])
    await pressClear()
    expect(setters.setPriority).toHaveBeenCalledWith([])
    expect(setters.setSortBy).not.toHaveBeenCalled()
    expect(onListUpdate).toHaveBeenCalledTimes(1)
    expect(onListUpdate).toHaveBeenCalledWith(expect.objectContaining({ id: 'l1', sortBy: 'priority', filterPriority: 'all' }))
  })

  it('reads the filter on screen before it has been saved', async () => {
    renderList('l1', filterState({ priority: [1] }), [list()])
    expect(await words()).toHaveTextContent('Filtered: Medium priority')
  })

  it('names "Not me (others)", and Clear takes it off (ADEV-1714)', async () => {
    renderList('l1', filterState({ assignee: ['not_current_user'] }), [list({ filterAssignee: 'not_current_user' })])
    expect(await words()).toHaveTextContent('Filtered: Assigned to others')
    await pressClear()
    expect(setters.setAssignee).toHaveBeenCalledWith([])
    expect(onListUpdate).toHaveBeenCalledWith(expect.objectContaining({ id: 'l1', filterAssignee: 'all' }))
  })

  it('returns to the list\'s default where core says so', async () => {
    renderList('l1', filterState({ priority: [3] }), [list({ filterPriority: '3', sortBy: undefined, followsDefaultView: false } as Partial<TaskList>)])
    await pressClear()
    expect(onDefaultView).toHaveBeenCalledWith('l1', 'return')
    expect(onListUpdate).not.toHaveBeenCalled()
  })

  it.each([
    ['no filter is on', filterState(), false],
    ['a search is on', filterState({ priority: [3], search: 'milk' }), false],
    ['only Show Tasks is on, on a board', filterState({ completed: 'incomplete' }), true],
  ])('is not there when %s', async (_name, state, boardMode) => {
    renderList('l1', state, [list()], boardMode)
    await settled()
    expect(screen.queryByTestId('filtered-line')).toBeNull()
  })

  it('is not there on a public list that is not the viewer\'s', async () => {
    renderList('someone-elses',filterState({ priority: [3] }), [list()])
    await settled()
    expect(screen.queryByTestId('filtered-line')).toBeNull()
  })

  it('a saved filter shows only what is added on top of it', async () => {
    const saved = list({ isVirtual: true, filterPriority: '3' } as Partial<TaskList>)
    renderList('l1', filterState({ priority: [3] }), [saved])
    await settled()
    expect(screen.queryByTestId('filtered-line')).toBeNull()
  })
})

describe('the "Filtered" line on My Tasks (ADEV-1707)', () => {
  it('names the person\'s filters, opens their sheet, and Clear saves each as not filtering', async () => {
    renderList('my-tasks', filterState({ priority: [3] }, { filterRepeating: 'daily' }))
    expect(await words()).toHaveTextContent(/^Filtered: Highest priority, /)
    fireEvent.click(await words())
    expect(onOpenSettings).toHaveBeenCalledWith('my-tasks')
    await pressClear()
    expect(myTasksChange).toHaveBeenCalledTimes(1)
    const [changes] = myTasksChange.mock.calls[0]
    expect(changes).toMatchObject({ filterPriority: 'all', filterRepeating: 'all' })
    expect(changes).not.toHaveProperty('sortBy')
    expect(onListUpdate).not.toHaveBeenCalled()
  })
})

describe('the "Filtered" line on a project (ADEV-1707)', () => {
  it.each(['list', 'board'] as const)('Clear on the %s hands back the filters alone', async view => {
    const onClear = vi.fn()
    const project = { ...noSavedFilters(), id: 'project-view', sortBy: 'priority', filterPriority: '3' } as never
    render(<FilteredLine viewKey="project:p1" list={project} view={view} lists={[]} onOpenSortFilters={vi.fn()} onClear={onClear} />)
    await pressClear()
    expect(onClear).toHaveBeenCalledTimes(1)
    expect(Object.keys(onClear.mock.calls[0][0])).toEqual(['filterPriority'])
  })
})

// ADEV-701 and ADEV-1681 had the button itself say filters are on. The line says it now, once.
it('the Sort & Filters button says nothing of filters (ADEV-1707)', () => {
  render(<ListSortFiltersButton onOpen={vi.fn()} />)
  expect(screen.getByTestId('list-sort-filters-button')).toHaveAccessibleDescription('Sort & Filters')
})
