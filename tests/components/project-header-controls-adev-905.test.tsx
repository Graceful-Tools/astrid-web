/**
 * ADEV-905 — an open project showed two headers: the top header's funnel and gear (which acted on
 * the list last selected underneath) above the board's own toolbar. The top header stays and its
 * funnel and gear now drive the project; the board drops its duplicates while that header shows.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, act } from '@testing-library/react'
import { buildTaskList } from '../fixtures/domain'
import { row } from '../fixtures/prisma-rows'
import { TaskManagerHeader } from '@/components/TaskManager/Header/TaskManagerHeader'
import { setProjectHeaderActions } from '@/hooks/use-project-header-actions'

vi.mock('@/hooks/useMyTasksPreferences', () => ({
  useMyTasksPreferences: () => row({ filters: { priority: [], dueDate: 'all', search: '' } }),
}))
vi.mock('@/hooks/use-selected-project', () => ({
  useSelectedProjectName: () => 'Astrid-Dev',
}))

const props = {
  isMobile: true,
  showHamburgerMenu: true,
  mobileView: 'list' as const,
  lists: [buildTaskList({ id: 'list-1', name: 'Health', ownerId: 'user-1' })],
  selectedListId: 'list-1',
  selectedTask: null,
  effectiveSession: { user: { id: 'user-1', email: 'a@b.c', name: 'A' } },
  mobileSearchMode: false,
  searchValue: '',
  toggleMobileSidebar: () => {},
  handleMobileBack: () => {},
  onLogoClick: () => {},
  handleMobileSearchStart: () => {},
  handleMobileSearchEnd: () => {},
  handleMobileSearchClear: () => {},
  handleMobileSearchKeyDown: () => {},
  onSearchChange: () => {},
  onShowKeyboardShortcuts: () => {},
}

const funnel = () => document.querySelector('[data-sort-filters-button]')
const gear = () => document.querySelector('[data-settings-button]')

describe('project header controls (ADEV-905)', () => {
  beforeEach(() => setProjectHeaderActions(null))
  afterEach(() => setProjectHeaderActions(null))

  it('ADEV-905: the header funnel and gear open the project, not the list selected beneath it', () => {
    const setShowSortFiltersFor = vi.fn()
    const setShowSettingsPopover = vi.fn()
    const openSortFilters = vi.fn()
    const openSettings = vi.fn()
    render(<TaskManagerHeader {...props} setShowSortFiltersFor={setShowSortFiltersFor} setShowSettingsPopover={setShowSettingsPopover} />)
    act(() => setProjectHeaderActions({ openSortFilters, openSettings, filtersOn: false, viewMode: 'list', onViewModeChange: vi.fn() }))

    fireEvent.click(funnel()!)
    fireEvent.click(gear()!)

    expect(openSortFilters).toHaveBeenCalledTimes(1)
    expect(openSettings).toHaveBeenCalledTimes(1)
    expect(setShowSortFiltersFor).not.toHaveBeenCalled()
    expect(setShowSettingsPopover).not.toHaveBeenCalled()
  })

  it('ADEV-905: no gear when the person cannot edit the project', () => {
    render(<TaskManagerHeader {...props} setShowSortFiltersFor={vi.fn()} setShowSettingsPopover={vi.fn()} />)
    act(() => setProjectHeaderActions({ openSortFilters: vi.fn(), filtersOn: false, viewMode: 'list', onViewModeChange: vi.fn() }))

    expect(funnel()).not.toBeNull()
    expect(gear()).toBeNull()
  })
})
