/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { buildTaskList } from '../fixtures/domain'
import { row } from '../fixtures/prisma-rows'
import { TaskManagerHeader } from '@/components/TaskManager/Header/TaskManagerHeader'
import type { TaskList } from '@/types/task'

vi.mock('@/hooks/useMyTasksPreferences', () => ({
  useMyTasksPreferences: () => row({ filters: { priority: [], dueDate: 'all', search: '' } }),
}))

const noop = () => {}

function draw({ lists = [], openList, isMobile = true }: { lists?: TaskList[]; openList: TaskList | null; isMobile?: boolean }) {
  return render(
    <TaskManagerHeader
      isMobile={isMobile} showHamburgerMenu mobileView="list" lists={lists} openList={openList} selectedListId="pub" selectedTask={null}
      effectiveSession={{ user: { id: 'me', email: 'a@b.c', name: 'A' } }}
      mobileSearchMode={false} searchValue="" toggleMobileSidebar={noop} handleMobileBack={noop} onLogoClick={noop}
      handleMobileSearchStart={noop} handleMobileSearchEnd={noop} handleMobileSearchClear={noop}
      handleMobileSearchKeyDown={noop} onSearchChange={noop} setShowSettingsPopover={noop} onShowKeyboardShortcuts={noop}
    />,
  )
}

const publicList = (overrides: Partial<TaskList> = {}) =>
  buildTaskList({ id: 'pub', name: 'Open recipes', privacy: 'PUBLIC', ownerId: 'someone-else', listMembers: [], ...overrides })

describe("someone else's public list in the phone and iPad header (ADEV-1340)", () => {
  it.each([['phone', true], ['iPad', false]])('shows its name and no gear on %s', (_width, isMobile) => {
    const { container } = draw({ openList: publicList(), isMobile })
    expect(screen.getByText('Open recipes')).toBeInTheDocument()
    expect(container.querySelector('[data-settings-button]')).toBeNull()
  })

  it("prefers the person's own copy, which carries a rename the page's copy does not", () => {
    const own = publicList({ name: 'Renamed', ownerId: 'me' })
    const { container } = draw({ lists: [own], openList: publicList() })
    expect(screen.getByText('Renamed')).toBeInTheDocument()
    expect(container.querySelector('[data-settings-button]')).not.toBeNull()
  })

  it('never names the header after a list that is not the selected one', () => {
    draw({ openList: publicList({ id: 'another', name: 'Previous list' }) })
    expect(screen.queryByText('Previous list')).toBeNull()
  })
})
