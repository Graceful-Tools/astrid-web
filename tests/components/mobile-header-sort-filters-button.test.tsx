/**
 * AWTD-1356 — Sort & Filters is a funnel in the list header, beside the gear.
 *
 * Jon filed this from an iPhone: the header showed only the gear, and sort and
 * filters were two taps away inside List Settings. *"Move sort on to an icon in
 * the list header next to the gear and not in settings."* Then, on the question
 * of whether 3-column should match: *"We are moving it to the header."*
 *
 * That reverses AWTD-1175, which deliberately kept the narrow layouts on the
 * iPhone shape — one button, sort reached through the gear — and whose stated
 * reason was that "a user list's header has ONE button, the gear". By the time
 * this was filed that header carried four (hamburger, chat, bell, gear), so the
 * premise had expired along with the rule.
 *
 * This suite covers the narrow header. The 3-column header is covered in
 * tests/components/two-column-add-task-visible.test.tsx.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render, screen, fireEvent } from '@testing-library/react'
import { buildTaskList } from '../fixtures/domain'
import { row } from '../fixtures/prisma-rows'
import { TaskManagerHeader } from '@/components/TaskManager/Header/TaskManagerHeader'

const mockUseMyTasksPreferences = vi.fn()
vi.mock('@/hooks/useMyTasksPreferences', () => ({
  useMyTasksPreferences: () => mockUseMyTasksPreferences(),
}))

beforeEach(() => {
  vi.clearAllMocks()
  mockUseMyTasksPreferences.mockReturnValue(row({
    filters: { priority: [], dueDate: 'all', search: '' },
  }))
})

const lists = [buildTaskList({ id: 'list-1', name: 'Health', ownerId: 'user-1' })]

const props = {
  isMobile: true,
  showHamburgerMenu: true,
  mobileView: 'list' as const,
  lists,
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
  setShowSettingsPopover: () => {},
  onShowKeyboardShortcuts: () => {},
  isTaskDragActive: false,
  onHamburgerDragHover: () => {},
}

const funnel = () => document.querySelector('[data-sort-filters-button]')
const gear = () => document.querySelector('[data-settings-button]')

describe('narrow list header: one gear, no funnel (ADEV-997)', () => {
  it('ADEV-997: a user list has one gear and no funnel', () => {
    render(<TaskManagerHeader {...props} />)

    expect(funnel()).toBeNull()
    expect(gear()).not.toBeNull()
  })

  it('ADEV-997: the gear opens List Settings', () => {
    const setShowSettingsPopover = vi.fn()
    render(<TaskManagerHeader {...props} setShowSettingsPopover={setShowSettingsPopover} />)

    fireEvent.click(gear()!)

    expect(setShowSettingsPopover).toHaveBeenCalledWith('list-1')
  })

  it('ADEV-1185: the phone gear is never told about filters, so they cannot hide admin options', () => {
    // A list saved as "Show: Incomplete" counted as filtered, and the gear became a funnel with no
    // way to Members or Admin, even for the list's owner.
    const read = (file: string) => readFileSync(join(process.cwd(), 'components', file), 'utf8')
    const mount = read('TaskManagerView.tsx').match(/<TaskManagerHeader\b[\s\S]*?\n\s*\/>/)?.[0]
    expect(mount).toContain('setShowSettingsPopover')
    // The My Tasks title still gets its own two filters to name them; nothing says "filters are on".
    expect(mount).not.toMatch(/filtersOn|hasActiveFilters/)
  })

  it('adds no second funnel to a system list, whose one button is already one', () => {
    // On my-tasks/today/etc. the single header button is itself a funnel — its
    // settings popover IS the filter panel — so a second would be a duplicate.
    render(<TaskManagerHeader {...props} selectedListId="my-tasks" />)

    expect(document.querySelectorAll('[data-sort-filters-button]')).toHaveLength(0)
    expect(gear()).not.toBeNull()
  })
})
