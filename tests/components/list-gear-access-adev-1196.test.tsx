/**
 * @vitest-environment jsdom
 *
 * ADEV-1196: who sees a list's gear is one answer (core's `surfaceHeader`, asked through
 * lib/list-header-access.ts) for the phone header and the desktop header. They used to decide
 * separately: desktop hid the gear from a member of a public list, and phone did not know a list
 * was being viewed from Featured.
 */
import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { buildTaskList } from '../fixtures/domain'
import { row } from '../fixtures/prisma-rows'
import { listHeaderAccess } from '@/lib/list-header-access'
import { TaskManagerHeader } from '@/components/TaskManager/Header/TaskManagerHeader'
import { ListHeaderControls } from '@/components/TaskManager/MainContent/ListHeaderActions'

vi.mock('@/hooks/useMyTasksPreferences', () => ({
  useMyTasksPreferences: () => row({ filters: { priority: [], dueDate: 'all', search: '' } }),
}))

const noop = () => {}
const ME = 'me'
const listFor = (role: 'owner' | 'admin' | 'member' | 'viewer' | null, privacy: 'PRIVATE' | 'PUBLIC') =>
  buildTaskList({
    id: 'list-1',
    name: 'Health',
    privacy,
    ownerId: role === 'owner' ? ME : 'someone-else',
    listMembers: role && role !== 'owner' ? [row({ userId: ME, role })] : [],
  })

const gearIn = (container: HTMLElement) => Boolean(container.querySelector('[data-settings-button]'))

function phone(list: ReturnType<typeof listFor>, featured: boolean) {
  const { container, unmount } = render(
    <TaskManagerHeader
      isMobile showHamburgerMenu mobileView="list" lists={[list]} selectedListId="list-1" selectedTask={null}
      effectiveSession={{ user: { id: ME, email: 'a@b.c', name: 'A' } }} isViewingFromFeatured={featured}
      mobileSearchMode={false} searchValue="" toggleMobileSidebar={noop} handleMobileBack={noop} onLogoClick={noop}
      handleMobileSearchStart={noop} handleMobileSearchEnd={noop} handleMobileSearchClear={noop}
      handleMobileSearchKeyDown={noop} onSearchChange={noop} setShowSettingsPopover={noop} onShowKeyboardShortcuts={noop}
    />,
  )
  const shown = gearIn(container)
  unmount()
  return shown
}

function desktop(list: ReturnType<typeof listFor>, featured: boolean) {
  const { container, unmount } = render(
    <ListHeaderControls
      surface="list" access={listHeaderAccess(list, ME, featured)} hasBoard={false} boardMode={false} isSearching={false}
      onCopy={noop} onOpenSettings={noop} onOpenSortFilters={noop}
    />,
  )
  const shown = gearIn(container)
  unmount()
  return shown
}

describe('ADEV-1196: one rule for the list gear', () => {
  const cases: Array<[string, Parameters<typeof listFor>, boolean, boolean]> = [
    ['owner', ['owner', 'PRIVATE'], false, true],
    ['admin', ['admin', 'PRIVATE'], false, true],
    ['member', ['member', 'PRIVATE'], false, true],
    ['owner of a public list', ['owner', 'PUBLIC'], false, true],
    ['admin of a public list', ['admin', 'PUBLIC'], false, true],
    ['member of a public list', ['member', 'PUBLIC'], false, true],
    ['passer-by on a public list', [null, 'PUBLIC'], false, false],
    // Jon, 2026-12-24: someone who is not a member does not see list settings. A private list can be
    // open without a role (a GitHub label's list, seen through a task that carries the label).
    ['non-member with a private list open', [null, 'PRIVATE'], false, false],
    ['read-only viewer of a private list', ['viewer', 'PRIVATE'], false, false],
    ['anyone browsing from Featured', ['owner', 'PUBLIC'], true, false],
  ]

  it.each(cases)('%s', (_who, args, featured, expected) => {
    const list = listFor(...args)
    expect({ phone: phone(list, featured), desktop: desktop(list, featured) }).toEqual({ phone: expected, desktop: expected })
  })
})
