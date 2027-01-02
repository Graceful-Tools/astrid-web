/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1560: My Tasks' Sort & Filters is the rows a list and a project draw, saved in the account's
 * My Tasks preferences. The popover and the preferences hook are the real ones; only the network
 * is not. Its header icon keeps one colour whether or not a filter is on.
 */
import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/hooks/use-sse-subscription', () => ({ useSSESubscription: vi.fn() }))

// Radix Select cannot be opened in jsdom; a native <select> with the same values can be driven.
vi.mock('@/components/ui/select', async () => {
  const ReactModule = await import('react')
  type Props = { value?: string; onValueChange?: (value: string) => void; children?: React.ReactNode }
  const Ctx = ReactModule.createContext<Props>({})
  return {
    Select: (props: Props) => <Ctx.Provider value={props}>{props.children}</Ctx.Provider>,
    SelectTrigger: () => null,
    SelectValue: () => null,
    SelectContent: ({ children }: Props) => {
      const select = ReactModule.useContext(Ctx)
      return <select value={select.value} onChange={event => select.onValueChange?.(event.target.value)}>{children}</select>
    },
    SelectItem: ({ value, children }: Props) => <option value={value}>{children}</option>,
  }
})

import { TaskManagerHeader } from '@/components/TaskManager/Header/TaskManagerHeader'
import { ListSettingsHost } from '@/components/TaskManager/MainContent/ListSettingsHost'
import { useFilterState } from '@/hooks/useFilterState'
import { loadCoreRules } from '@/lib/core-rules/wasm'
import { setProjectViewCore } from '@/lib/project-view'
import type { User } from '@/types/task'
import { buildTask, buildTaskList } from '../fixtures/domain'

const me = { id: 'u1', name: 'Jo', email: 'jo@example.com' } as User
const sam = { id: 'u2', name: 'Sam', email: 'sam@example.com' } as User
const lists = [buildTaskList({ id: 'home', name: 'Home', ownerId: 'u1' })]
const tasks = [
  buildTask({ id: 'daily', title: 'Water plants', assigneeId: 'u1', creatorId: 'u2', repeating: 'daily', lists }),
  buildTask({ id: 'once', title: 'Buy milk', assigneeId: 'u1', creatorId: 'u1', repeating: 'never', lists: [] }),
]

let stored: Record<string, unknown>

function MyTasks() {
  const filterState = useFilterState({ selectedListId: 'my-tasks', currentUserId: 'u1' })
  return (
    <>
      <ul>{filterState.applyFiltersToTasks(tasks, 'u1', lists, true).map(task => <li key={task.id}>{task.title}</li>)}</ul>
      <ListSettingsHost
        {...({
          variant: 'desktop', selectedListId: 'my-tasks', lists, currentUser: me, availableUsers: [me, sam],
          showSettingsPopover: 'my-tasks', setShowSettingsPopover: () => {}, canEditListSettings: () => true,
          selectedListInfo: { name: 'My Tasks' }, filterState,
        } as unknown as React.ComponentProps<typeof ListSettingsHost>)}
      />
    </>
  )
}

const shown = () => within(document.querySelector('ul')!).queryAllByRole('listitem', { hidden: true }).map(item => item.textContent)
const pick = (row: string, value: string) =>
  fireEvent.change(within(screen.getByTestId(row)).getByRole('combobox'), { target: { value } })

beforeEach(() => {
  stored = {}
  setProjectViewCore(loadCoreRules()!.runJson)
  global.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (init?.method === 'PATCH') stored = { ...stored, ...JSON.parse(init.body as string) }
    return { ok: true, json: async () => stored } as Response
  }) as typeof fetch
})
afterEach(() => setProjectViewCore(null))

describe("ADEV-1560: My Tasks' Sort & Filters", () => {
  it("draws a list's rows, without Assignee", async () => {
    render(<MyTasks />)
    // In core's own words, which load after the rest (ADEV-1741).
    expect((await screen.findByTestId('includeAssigned-row')).textContent).toContain('Assigned to me by others')
    expect(screen.getAllByTestId(/-row$/).map(row => row.dataset.testid)).toEqual([
      'sort-by-row', 'show-tasks-row', 'due-date-filter-row', 'includeAssigned-row', 'priority-filter-row',
      'assigned-by-filter-row', 'status-filter-row', 'repeating-filter-row', 'in-lists-row',
    ])
  })

  it.each([
    ['repeating-filter-row', 'daily', ['Water plants'], { filterRepeating: 'daily' }],
    ['assigned-by-filter-row', 'current_user', ['Buy milk'], { filterAssignedBy: 'current_user' }],
    ['assigned-by-filter-row', 'u2', ['Water plants'], { filterAssignedBy: 'u2' }],
    ['in-lists-row', 'list:home', ['Water plants'], { filterInLists: 'list:home' }],
  ])('%s set to %s narrows the tasks and is saved', async (row, value, expected, saved) => {
    render(<MyTasks />)
    await screen.findByTestId(row)
    expect(shown().sort()).toEqual(['Buy milk', 'Water plants'])
    pick(row, value)
    expect(shown()).toEqual(expected)
    await waitFor(() => expect(stored).toMatchObject(saved), { timeout: 2000 })
  })

  it('a filter set on the phone narrows the web, and Clear all brings the tasks back', async () => {
    stored = { filterRepeating: 'daily' }
    render(<MyTasks />)
    await waitFor(() => expect(shown()).toEqual(['Water plants']))
    fireEvent.click(screen.getByRole('button', { name: 'Clear All' }))
    expect(shown().sort()).toEqual(['Buy milk', 'Water plants'])
    await waitFor(() => expect(stored).toMatchObject({ filterRepeating: 'all' }), { timeout: 2000 })
  })

  it('ADEV-1741: set to Today, what somebody else assigned shows once asked for, and Clear All keeps that choice', async () => {
    stored = { filterDueDate: 'today' }
    render(<MyTasks />)
    await waitFor(() => expect(shown()).toEqual([]))
    await screen.findByTestId('includeAssigned-row')
    pick('includeAssigned-row', 'all')
    expect(shown()).toEqual(['Water plants'])
    await waitFor(() => expect(stored).toEqual({ filterDueDate: 'today', includeAssigned: 'all' }), { timeout: 2000 })

    fireEvent.click(screen.getByRole('button', { name: 'Clear All' }))
    await waitFor(() => expect(stored).toMatchObject({ filterDueDate: 'all', includeAssigned: 'all' }), { timeout: 2000 })
    // It is not a filter, so alone it leaves nothing to clear.
    expect(screen.queryByRole('button', { name: 'Clear All' })).toBeNull()
  })
})

describe('ADEV-1560: the My Tasks filter icon', () => {
  const noop = () => {}
  const icon = async (saved: Record<string, unknown>) => {
    stored = saved
    const { container, unmount } = render(
      <TaskManagerHeader
        {...({
          isMobile: true, showHamburgerMenu: true, mobileView: 'list', lists, selectedListId: 'my-tasks', selectedTask: null,
          effectiveSession: { user: me }, mobileSearchMode: false, searchValue: '', toggleMobileSidebar: noop,
          handleMobileBack: noop, onLogoClick: noop, handleMobileSearchStart: noop, handleMobileSearchEnd: noop,
          handleMobileSearchClear: noop, handleMobileSearchKeyDown: noop, onSearchChange: noop,
          setShowSettingsPopover: noop, onShowKeyboardShortcuts: noop, isTaskDragActive: false, onHamburgerDragHover: noop,
        } as unknown as React.ComponentProps<typeof TaskManagerHeader>)}
      />,
    )
    if (saved.filterDueDate) await waitFor(() => expect(container.textContent).toContain('Today'))
    const html = container.querySelector('[data-settings-button]')!.outerHTML
    unmount()
    return html
  }

  it('looks the same with a filter on as with none', async () => {
    expect(await icon({ filterDueDate: 'today', filterRepeating: 'daily' })).toBe(await icon({}))
  })
})
