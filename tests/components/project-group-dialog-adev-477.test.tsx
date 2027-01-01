/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-477 — a project is just a group of lists. The group dialog is name, colour, lists and
 * delete; the board's gear opens the one list's settings when the board shows one list.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn(), apiPatch: vi.fn(), apiCall: vi.fn(), refusalReason: () => null }))
vi.mock('@/lib/api', () => api)
const projectsApi = vi.hoisted(() => ({ removeLoadedProject: vi.fn(), renameLoadedProject: vi.fn() }))
vi.mock('@/lib/client-projects', () => ({
  loadProjectsOnce: vi.fn(async () => []),
  peekLoadedProjects: vi.fn(() => []),
  subscribeLoadedProjects: vi.fn(() => () => {}),
  fetchProjects: vi.fn(async () => []),
  ...projectsApi,
}))
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { id: 'owner' } } }) }))
vi.mock('@/hooks/use-project-board-rows', () => ({
  useProjectBoardRows: () => ({ listIds: ['a'], loaded: true, saveFailed: false, save: vi.fn() }),
}))
vi.mock('@/components/list-settings-popover', () => ({
  ListSettingsPopover: ({ list }: { list: { id: string } }) => <div data-testid="list-settings-open">{list.id}</div>,
}))

import { ProjectBoard } from '@/components/projects/ProjectBoard'
import { ProjectGroupDialog } from '@/components/projects/ProjectGroupDialog'

const lists = [
  { id: 'a', name: 'Alpha', projectId: 'p1' },
  { id: 'b', name: 'Beta', projectId: 'p1' },
]

describe('ADEV-477 project group dialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.apiGet.mockResolvedValue({ json: async () => ({ lists }) })
    api.apiPatch.mockResolvedValue({ ok: true })
    api.apiCall.mockResolvedValue({ ok: true })
  })

  it('offers name, colour, lists and delete, and nothing else', async () => {
    render(
      <ProjectGroupDialog
        projectId="p1"
        projectName="Fund"
        project={{ id: 'p1', ownerId: 'owner' }}
        open
        onOpenChange={() => {}}
      />,
    )
    expect(screen.getByTestId('project-settings-name')).toBeTruthy()
    expect(screen.getByRole('radiogroup')).toBeTruthy()
    expect(await screen.findByText('Alpha')).toBeTruthy()
    expect(screen.getByTestId('project-settings-delete')).toBeTruthy()
    expect(screen.queryByTestId('project-settings-description')).toBeNull()
    expect(screen.queryByTestId('project-settings-nav')).toBeNull()
  })

  it('saves the colour with the name', async () => {
    render(<ProjectGroupDialog projectId="p1" projectName="Fund" project={{ id: 'p1', ownerId: 'owner' }} open onOpenChange={() => {}} />)
    const swatch = screen.getAllByRole('radio').find(radio => radio.getAttribute('aria-checked') === 'false')!
    fireEvent.click(swatch)
    fireEvent.click(screen.getByTestId('project-settings-save'))
    await waitFor(() =>
      expect(api.apiPatch).toHaveBeenCalledWith('/api/v1/projects/p1', { color: swatch.getAttribute('aria-label') }),
    )
  })

  it('deletes the group after a confirmation, only for the owner', async () => {
    const onOpenChange = vi.fn()
    const { unmount } = render(
      <ProjectGroupDialog projectId="p1" projectName="Fund" project={{ id: 'p1', ownerId: 'owner' }} open onOpenChange={onOpenChange} />,
    )
    fireEvent.click(screen.getByTestId('project-settings-delete'))
    fireEvent.click(await screen.findByTestId('projects-settings-delete-confirm'))
    await waitFor(() => expect(api.apiCall).toHaveBeenCalledWith('/api/v1/projects/p1', { method: 'DELETE' }))
    expect(projectsApi.removeLoadedProject).toHaveBeenCalledWith('p1')
    unmount()
    render(<ProjectGroupDialog projectId="p1" projectName="Fund" project={{ id: 'p1', ownerId: 'someone' }} open onOpenChange={() => {}} />)
    expect(screen.queryByTestId('project-settings-delete')).toBeNull()
  })

  it('a list name opens that list\'s settings', async () => {
    const onOpenList = vi.fn()
    render(<ProjectGroupDialog projectId="p1" projectName="Fund" onOpenList={onOpenList} open onOpenChange={() => {}} />)
    fireEvent.click(await screen.findByTestId('project-group-open-list-b'))
    expect(onOpenList).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }))
  })
})

describe('ADEV-477 the board gear', () => {
  const listSettings = {
    availableUsers: [],
    canEditList: () => true,
    onUpdate: vi.fn(),
    onDelete: vi.fn(),
  }
  const board = (withSettings = true) => (
    <ProjectBoard
      projectId="p1"
      projectName="Fund"
      canEditSettings
      lists={lists as never}
      allTasks={[]}
      currentUser={{ id: 'owner' } as never}
      onUpdateTask={() => {}}
      onCreateTask={async () => null}
      listSettings={withSettings ? (listSettings as never) : undefined}
    />
  )

  beforeEach(() => {
    vi.clearAllMocks()
    api.apiGet.mockResolvedValue({ json: async () => ({ lists }) })
  })

  it('opens the list\'s own settings when the board shows one list', async () => {
    render(board())
    fireEvent.click(screen.getByTestId('project-board-settings'))
    expect((await screen.findByTestId('list-settings-open')).textContent).toBe('a')
    expect(screen.queryByTestId('project-settings-dialog')).toBeNull()
  })

  it('opens the group dialog without list settings wiring', () => {
    render(board(false))
    fireEvent.click(screen.getByTestId('project-board-settings'))
    expect(screen.getByTestId('project-settings-dialog')).toBeTruthy()
  })

  // ADEV-1185: a list owner who is not the project's admin still gets the gear.
  describe('ADEV-1185 list owner who does not administer the project', () => {
    const asListOwner = (canEditList: (list: { id: string }) => boolean) => (
      <ProjectBoard
        projectId="p1"
        projectName="Fund"
        lists={lists as never}
        allTasks={[]}
        currentUser={{ id: 'owner' } as never}
        onUpdateTask={() => {}}
        onCreateTask={async () => null}
        listSettings={{ ...listSettings, canEditList } as never}
      />
    )

    it('shows the gear and opens the one list they run', async () => {
      render(asListOwner(list => list.id === 'a'))
      fireEvent.click(screen.getByTestId('project-board-settings'))
      expect((await screen.findByTestId('list-settings-open')).textContent).toBe('a')
      expect(screen.queryByTestId('project-settings-dialog')).toBeNull()
    })

    it('shows no gear when they run none of the lists', () => {
      render(asListOwner(() => false))
      expect(screen.queryByTestId('project-board-settings')).toBeNull()
    })
  })

  // Jon, 2026-12-02: decisions are native to tasks and comments, so the board has no Decisions button.
  it('draws no Decisions control on the board', () => {
    render(board())
    expect(screen.queryByTestId('project-decisions')).toBeNull()
  })

  // ADEV-532, then ADEV-1677: it did not scroll on an iPad, because the lists were a scroller inside
  // a scroller. The gesture itself is tested in e2e/surface-sheets.spec.ts.
  it('ADEV-1677: has one scroller, holding name and lists, with Save outside it', () => {
    render(<ProjectGroupDialog projectId="p1" projectName="Fund" project={{ id: 'p1', ownerId: 'owner' }} open onOpenChange={() => {}} />)
    const scrollersOf = (testId: string) => {
      const found: Element[] = []
      for (let el: Element | null = screen.getByTestId(testId); el; el = el.parentElement) {
        if (el.classList.contains('overflow-y-auto')) found.push(el)
      }
      return found
    }
    expect(scrollersOf('project-settings-lists')).toHaveLength(1)
    expect(scrollersOf('project-settings-name')).toEqual(scrollersOf('project-settings-lists'))
    expect(scrollersOf('project-settings-save')).toHaveLength(0)
  })

  it('ADEV-1677: Escape closes it, unless an open menu inside already took the key', () => {
    const onOpenChange = vi.fn()
    render(<ProjectGroupDialog projectId="p1" projectName="Fund" project={{ id: 'p1', ownerId: 'owner' }} open onOpenChange={onOpenChange} />)
    const name = screen.getByTestId('project-settings-name')
    // A Radix menu handles Escape on the document first and marks it handled.
    const take = (event: Event) => event.preventDefault()
    document.addEventListener('keydown', take, true)
    fireEvent.keyDown(name, { key: 'Escape' })
    document.removeEventListener('keydown', take, true)
    expect(onOpenChange).not.toHaveBeenCalled()
    fireEvent.keyDown(name, { key: 'Escape' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
