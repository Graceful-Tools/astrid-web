/**
 * @vitest-environment jsdom
 *
 * ADEV-1750 — Hide puts the "Filtered" line away on a list, My Tasks and a project, in this browser,
 * and leaves the filters on. An added or changed filter brings it back; a refresh shows it for a moment.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ListFilteredLine } from '@/components/TaskManager/MainContent/ListFilteredLine'
import type { ListFilterState } from '@/components/TaskManager/MainContent/list-filter-state'
import { FilteredLine } from '@/components/list-settings/FilteredLine'
import { FILTERED_LINE_HIDDEN_KEY, SHOWN_AFTER_REFRESH_MS } from '@/hooks/use-filtered-line-hidden'
import { loadCoreRules } from '@/lib/core-rules/wasm'
import { setProjectViewCore } from '@/lib/project-view'
import { signalRefreshed } from '@/lib/refresh-signal'
import { noSavedFilters } from '@/lib/view-filters'
import { buildTaskList } from '../fixtures/domain'

beforeEach(() => {
  const core = loadCoreRules()
  if (!core) throw new Error('packages/astrid-rules did not load')
  setProjectViewCore(core.runJson)
  window.localStorage.clear()
})
afterEach(() => {
  vi.useRealTimers()
  setProjectViewCore(null)
})

type Filters = Record<string, string | null>
const onClear = vi.fn()

const project = (filters: Filters, { id = 'p1', view = 'list' as 'list' | 'board', loaded = true } = {}) => (
  <FilteredLine
    viewKey={`project:${id}`} loaded={loaded} list={{ ...noSavedFilters(), ...filters, id: 'project-view' } as never}
    view={view} lists={[]} onOpenSortFilters={vi.fn()} onClear={onClear}
  />
)

const myTasksChange = vi.fn()
const onListUpdate = vi.fn(async () => {})
function listLine(id: string, filters: Filters, loading = false) {
  const state = {
    filters: { search: '', priority: filters.filterPriority ? [Number(filters.filterPriority)] : [], assignee: [], dueDate: 'all', completed: 'default', hiddenStatuses: [], sortBy: 'priority' },
    myTasks: { values: { ...noSavedFilters(), ...filters }, onChange: myTasksChange, loading },
  } as unknown as ListFilterState
  return (
    <ListFilteredLine
      selectedListId={id} lists={[buildTaskList({ id: 'l1', name: 'Home', ownerId: 'me', ...filters })]} filterState={state}
      boardMode={false} isOneColumn={false} currentUserId="me"
      onListUpdate={onListUpdate} onOpenSettings={vi.fn()} onOpenSortFilters={vi.fn()}
    />
  )
}

const line = () => screen.queryByTestId('filtered-line')
const pressHide = async () => fireEvent.click(await screen.findByRole('button', { name: 'Hide the filter line' }))
const wait = (ms: number) => act(() => new Promise<void>(resolve => setTimeout(resolve, ms)))
/** Past the moment a taken-off filter is forgotten. */
const settled = () => wait(400)

const HIGH = { filterPriority: '2' }
const surfaces: [string, (filters: Filters) => React.ReactElement][] = [
  ['a list', filters => listLine('l1', filters)],
  ['My Tasks', filters => listLine('my-tasks', filters)],
  ['a project', filters => project(filters)],
]

describe.each(surfaces)('Hide on %s (ADEV-1750)', (_name, draw) => {
  it('removes the line, keeps the filters, and is remembered', async () => {
    const { unmount } = render(draw(HIGH))
    expect(await screen.findByTestId('filtered-line-hide')).toHaveTextContent('Hide')
    await pressHide()
    expect(line()).toBeNull()
    for (const write of [onClear, onListUpdate, myTasksChange]) expect(write).not.toHaveBeenCalled()
    unmount()
    render(draw(HIGH))
    await settled()
    expect(line()).toBeNull()
  })

  it('a changed filter brings it back', async () => {
    const { rerender } = render(draw(HIGH))
    await pressHide()
    rerender(draw({ filterPriority: '3' }))
    expect(line()).toHaveTextContent('Highest priority')
  })
})

describe('when a hidden line returns (ADEV-1750)', () => {
  const two = { ...HIGH, filterDueDate: 'today' }

  it('an added filter brings it back; taking one off and sorting do not', async () => {
    const { rerender } = render(project(two))
    await pressHide()
    rerender(project({ ...two, sortBy: 'when' }))
    expect(line()).toBeNull()
    rerender(project(HIGH))
    await settled()
    expect(line()).toBeNull()
    rerender(project(two))
    expect(line()).toBeInTheDocument()
  })

  it('a filter cleared and set again brings it back', async () => {
    const { rerender } = render(project(HIGH))
    await pressHide()
    rerender(project({}))
    await settled()
    rerender(project(HIGH))
    expect(line()).toBeInTheDocument()
  })

  it('stays away while the view is still being read', async () => {
    const first = render(project(HIGH))
    await pressHide()
    first.unmount()
    const { rerender } = render(project({}, { loaded: false }))
    await settled()
    rerender(project(HIGH))
    expect(line()).toBeNull()
    cleanup()

    window.localStorage.clear()
    const mine = render(listLine('my-tasks', HIGH))
    await pressHide()
    mine.unmount()
    const again = render(listLine('my-tasks', {}, true))
    await settled()
    again.rerender(listLine('my-tasks', HIGH))
    expect(line()).toBeNull()
  })

  it('is hidden in list and board view alike, Show Tasks included, and on no other project', async () => {
    const filters = { ...HIGH, filterCompletion: 'completed' }
    const { rerender } = render(project(filters, { view: 'board' }))
    await pressHide()
    rerender(project(filters))
    expect(line()).toBeNull()
    rerender(project(filters, { id: 'p2' }))
    expect(line()).toBeInTheDocument()
  })

  it('still hides where this browser keeps nothing', async () => {
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    const unread = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    render(project(HIGH))
    await pressHide()
    expect(line()).toBeNull()
    blocked.mockRestore()
    unread.mockRestore()
  })

  it('reads past a damaged entry', async () => {
    window.localStorage.setItem(FILTERED_LINE_HIDDEN_KEY, '{"project:p1":4')
    render(project(HIGH))
    expect(await screen.findByTestId('filtered-line')).toBeInTheDocument()
  })
})

describe('a refresh shows a hidden line for a moment (ADEV-1750)', () => {
  it('a pull down shows it, then it goes; Hide puts it away at once', async () => {
    render(project(HIGH))
    await pressHide()
    vi.useFakeTimers()
    act(() => signalRefreshed())
    expect(line()).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(SHOWN_AFTER_REFRESH_MS - 1) })
    expect(line()).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(1) })
    expect(line()).toBeNull()

    act(() => signalRefreshed())
    fireEvent.click(screen.getByTestId('filtered-line-hide'))
    expect(line()).toBeNull()
  })

  it.each([['reload', true], ['navigate', false]] as const)('a page opened by %s: shown %s', async (type, shown) => {
    const first = render(project(HIGH))
    await pressHide()
    first.unmount()

    // A new page: the module's own memory starts again, and the browser says how it was opened.
    vi.resetModules()
    vi.spyOn(performance, 'now').mockReturnValue(1000)
    performance.getEntriesByType = vi.fn(() => [{ type }]) as never
    const fresh = await import('@/hooks/use-filtered-line-hidden')
    const ask = (kept: readonly string[]) => ({ hidden: true, remember: [...kept] })
    const Probe = () => <p>{String(fresh.useFilteredLineHidden({ viewKey: 'project:p1', ask, loaded: true, drawable: true }).hidden)}</p>
    render(<Probe />)
    expect(screen.getByText(String(!shown))).toBeInTheDocument()
    vi.restoreAllMocks()
  })
})
