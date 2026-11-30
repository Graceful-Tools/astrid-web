/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-477 — a project is a group of lists, so its dialog edits only the name and colour (saved as
 * you go), the lists in it, and delete. The board's gear opens list settings when one list is
 * shown and this dialog when there are several.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn(), apiPatch: vi.fn(), apiCall: vi.fn() }))
vi.mock('@/lib/api', () => ({ ...api, refusalReason: () => null }))
const projects = vi.hoisted(() => ({ list: [] as unknown[] }))
vi.mock('@/hooks/use-loaded-projects', () => ({ useLoadedProjects: () => projects.list }))
vi.mock('@/lib/client-projects', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/client-projects')>()),
  renameLoadedProject: vi.fn(),
  removeLoadedProject: vi.fn(),
  fetchProjects: vi.fn(async () => []),
}))
const userLists = vi.hoisted(() => ({ lists: [] as unknown[] }))
vi.mock('@/hooks/use-user-lists', () => ({ useUserLists: () => ({ lists: userLists.lists, reload: vi.fn() }) }))
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { id: 'me' } } }) }))

import { ProjectGroupDialog } from '@/components/projects/ProjectGroupDialog'
import { ProjectBoard } from '@/components/projects/ProjectBoard'

describe('ADEV-477 group dialog', () => {
  const onOpenChange = vi.fn()
  const onOpenList = vi.fn()
  beforeEach(() => {
    vi.clearAllMocks()
    api.apiPatch.mockResolvedValue({})
    api.apiCall.mockResolvedValue({})
    projects.list = [{ id: 'p1', name: 'Astrid', ownerId: 'me', members: [] }]
    userLists.lists = [
      { id: 'l1', name: 'Web', projectId: 'p1' },
      { id: 'l2', name: 'iOS', projectId: 'p1' },
    ]
  })

  const open = () =>
    render(
      <ProjectGroupDialog
        projectId="p1"
        projectName="Astrid"
        projectColor={null}
        open
        onOpenChange={onOpenChange}
        onOpenList={onOpenList}
      />,
    )

  it('ADEV-477: has name, colour, lists and delete, and nothing else', () => {
    open()
    expect(screen.getByTestId('project-settings-name')).toBeTruthy()
    expect(screen.getByRole('radiogroup')).toBeTruthy()
    expect(screen.getByTestId('project-settings-lists')).toBeTruthy()
    expect(screen.getByTestId('project-settings-delete')).toBeTruthy()
    expect(screen.queryByTestId('project-settings-nav')).toBeNull()
    expect(screen.queryByTestId('project-settings-description')).toBeNull()
    expect(screen.queryByTestId('project-settings-save')).toBeNull()
  })

  it('ADEV-477: a name saves on blur and shows Saved', async () => {
    open()
    const input = screen.getByTestId('project-settings-name')
    fireEvent.change(input, { target: { value: 'Astrid 2' } })
    fireEvent.blur(input)
    await waitFor(() => expect(api.apiPatch).toHaveBeenCalledWith('/api/v1/projects/p1', { name: 'Astrid 2' }))
    expect((await screen.findByTestId('project-settings-status-name')).textContent).toBe('Saved')
  })

  it('ADEV-477: a failed save keeps the typed text and Done does not close', async () => {
    api.apiPatch.mockRejectedValue(new Error('no'))
    open()
    const input = screen.getByTestId('project-settings-name') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'Kept' } })
    fireEvent.click(screen.getByTestId('project-settings-done'))
    expect((await screen.findByTestId('project-settings-status-name')).textContent).toContain('Could not save')
    expect(input.value).toBe('Kept')
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })

  it('ADEV-477: a colour saves when picked', async () => {
    open()
    fireEvent.click(screen.getAllByRole('radio')[1])
    await waitFor(() => expect(api.apiPatch).toHaveBeenCalledWith('/api/v1/projects/p1', { color: expect.any(String) }))
  })

  it("ADEV-477: a list's name opens that list's settings and closes the dialog", () => {
    open()
    fireEvent.click(screen.getByTestId('project-settings-open-list-l2'))
    expect(onOpenList).toHaveBeenCalledWith('l2')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('ADEV-477: delete asks first, then deletes the project', async () => {
    open()
    fireEvent.click(screen.getByTestId('project-settings-delete'))
    fireEvent.click(await screen.findByTestId('projects-settings-delete-confirm'))
    await waitFor(() => expect(api.apiCall).toHaveBeenCalledWith('/api/v1/projects/p1', { method: 'DELETE' }))
  })

  it('ADEV-477: only the owner is offered delete', () => {
    projects.list = [{ id: 'p1', name: 'Astrid', ownerId: 'x', members: [{ userId: 'me', role: 'admin' }] }]
    open()
    expect(screen.queryByTestId('project-settings-delete')).toBeNull()
  })
})

describe('ADEV-477 the board gear', () => {
  const onOpenListSettings = vi.fn()
  beforeEach(() => {
    vi.clearAllMocks()
    api.apiGet.mockResolvedValue({ json: async () => ({ listIds: ['l1'] }) })
    api.apiPut.mockResolvedValue({ json: async () => ({ listIds: ['l1'] }) })
    projects.list = [{ id: 'p1', name: 'Astrid', ownerId: 'me', members: [] }]
    userLists.lists = []
  })

  const board = (listCount: number) =>
    render(
      <ProjectBoard
        projectId="p1"
        projectName="Astrid"
        canEditSettings
        lists={Array.from({ length: listCount }, (_, index) => ({ id: `l${index + 1}`, name: `L${index + 1}`, projectId: 'p1' })) as never}
        allTasks={[]}
        onUpdateTask={() => {}}
        onCreateTask={async () => null}
        onOpenListSettings={onOpenListSettings}
      />,
    )

  it('ADEV-477: with one list on the board the gear opens that list\'s settings', async () => {
    api.apiGet.mockResolvedValue({ json: async () => ({ listIds: ['l1'] }) })
    board(1)
    await waitFor(() => expect(screen.getByTestId('project-board')).toBeTruthy())
    await waitFor(() => expect(screen.queryAllByTestId('project-board-remove-l1').length).toBe(1))
    fireEvent.click(screen.getByTestId('project-board-settings'))
    expect(onOpenListSettings).toHaveBeenCalledWith('l1')
    expect(screen.queryByTestId('project-settings-dialog')).toBeNull()
  })

  it('ADEV-477: with several lists the gear opens the group dialog', async () => {
    api.apiGet.mockResolvedValue({ json: async () => ({ listIds: ['l1', 'l2'] }) })
    board(2)
    await waitFor(() => expect(screen.queryAllByTestId('project-board-remove-l2').length).toBe(1))
    fireEvent.click(screen.getByTestId('project-board-settings'))
    expect(await screen.findByTestId('project-settings-dialog')).toBeTruthy()
    expect(onOpenListSettings).not.toHaveBeenCalled()
  })
})
