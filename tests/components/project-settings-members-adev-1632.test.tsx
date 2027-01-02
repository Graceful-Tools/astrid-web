/**
 * ADEV-1632 (Jon, 2027-01-01): "Expect to see a members tab in projects setting that matches members
 * of lists". Project settings has the list's own tabs and roster, on the real astrid-core and core's
 * words. PO owns the project, PA is an admin of it and PM a member.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const flags = vi.hoisted(() => new Set<string>())
vi.mock('@/contexts/feature-flag-context', () => ({ useFeatureFlags: () => ({ isEnabled: (key: string) => flags.has(key), isReady: true }) }))
const viewer = vi.hoisted(() => ({ id: 'PO' }))
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: viewer } }) }))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }))
vi.mock('@/hooks/use-sse-subscription', () => ({ useSSESubscription: vi.fn() }))
vi.mock('@/hooks/use-project-board-rows', () => ({
  useProjectBoardRows: () => ({ listIds: ['L1'], loaded: true, saveFailed: false, save: vi.fn() }),
}))
vi.mock('@/components/list-settings-popover', () => ({
  ListSettingsPopover: ({ list }: { list: { id: string } }) => <div data-testid="list-settings-open">{list.id}</div>,
}))

import { ProjectBoard } from '@/components/projects/ProjectBoard'
import { ProjectGroupDialog } from '@/components/projects/ProjectGroupDialog'

const person = (id: string) => ({ id, name: id, image: null, email: `${id.toLowerCase()}@example.test` })
const PROJECT = {
  id: 'P', name: 'Launch', ownerId: 'PO', owner: person('PO'),
  members: [
    { userId: 'PA', role: 'admin', user: person('PA') },
    { userId: 'PM', role: 'member', user: person('PM') },
  ],
  lists: [
    { id: 'L1', name: 'Website', ownerId: 'PO', privacy: 'PRIVATE', listMembers: [] },
    { id: 'L2', name: 'Budget', ownerId: 'PO', privacy: 'PRIVATE', listMembers: [] },
  ],
}
const LISTS = PROJECT.lists.map(list => ({ ...list, projectId: 'P' }))
const INVITATION = { id: 'i1', email: 'new@example.test', role: 'member' }

let answers: Record<string, unknown>
let sent: Array<{ method: string; path: string; body?: unknown }>
const writes = () => sent.filter(({ method }) => method !== 'GET')

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.scrollIntoView ??= () => {}
})

beforeEach(() => {
  viewer.id = 'PO'
  flags.clear()
  flags.add('project_mode').add('project_members')
  sent = []
  answers = {
    '/api/v1/projects/P/members': {
      members: [{ user: person('PO'), role: 'owner' }, { user: person('PA'), role: 'admin' }, { user: person('PM'), role: 'member' }],
      invitations: [INVITATION],
      canManage: true,
    },
    '/api/v1/projects': { projects: [PROJECT] },
    '/api/v1/lists': { lists: LISTS },
  }
  global.fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const path = String(input)
    const method = init?.method ?? 'GET'
    sent.push({ method, path, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) })
    const answer = answers[path] ?? answers[path.split('?')[0]] ?? {}
    return new Response(JSON.stringify(method === 'GET' ? answer : {}), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as never
})

const dialog = (onOpenChange = vi.fn(), onLeftProject = vi.fn()) => {
  render(<ProjectGroupDialog projectId="P" projectName="Launch" project={PROJECT} open onOpenChange={onOpenChange} onLeftProject={onLeftProject} />)
  return { user: userEvent.setup(), onOpenChange, onLeftProject }
}
const rowOf = (name: string) => screen.getAllByTestId('list-member-row').find(row => within(row).queryByText(name))!
async function openMenu(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(within(rowOf(name)).getByRole('button', { name: /^More/ }))
  return screen.findByRole('menu')
}

describe('ADEV-1632 the Members tab of project settings', () => {
  it('opens on Members, with everybody in the project and the invitations still waiting', async () => {
    dialog()
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Members', 'Admin', 'Project & Agents'])
    expect(screen.getByRole('tab', { name: 'Members' })).toHaveAttribute('aria-selected', 'true')
    await screen.findByTestId('project-roster')
    for (const name of ['PO', 'PA', 'PM', 'new@example.test']) expect(rowOf(name)).toBeInTheDocument()
    // Words about one list have no place here.
    expect(screen.queryByText(/on this list/i)).toBeNull()
    expect(screen.queryByText('From Launch')).toBeNull()
  })

  it('adds somebody to the whole project, and says what that gives them', async () => {
    const { user } = dialog()
    await user.click(await screen.findByTestId('list-members-invite'))
    expect(screen.queryByTestId('invite-where-list')).toBeNull()
    expect(screen.getByText("They'll see every list in Launch, including lists added later.")).toBeInTheDocument()
    await user.type(screen.getByLabelText(/email address/i), 'ann@example.test')
    await user.click(screen.getByRole('button', { name: 'Send Invitation' }))
    await waitFor(() => expect(writes()).toEqual([
      { method: 'POST', path: '/api/v1/projects/P/members', body: { email: 'ann@example.test', role: 'member' } },
    ]))
  })

  it('changes a role, and never the owner\'s', async () => {
    const { user } = dialog()
    await screen.findByTestId('project-roster')
    expect(within(rowOf('PO')).queryByRole('button', { name: /^More/ })).toBeNull()
    const menu = await openMenu(user, 'PM')
    expect(within(menu).queryByRole('menuitemcheckbox')).toBeNull()
    await user.click(within(menu).getByText('Make Admin'))
    await waitFor(() => expect(writes()).toEqual([{ method: 'PATCH', path: '/api/v1/projects/P/members/PM', body: { role: 'admin' } }]))
  })

  it('removes somebody after naming the lists they lose', async () => {
    const { user } = dialog()
    await screen.findByTestId('project-roster')
    await user.click(within(await openMenu(user, 'PM')).getByText('Remove from Launch'))
    const confirm = await screen.findByTestId('project-departure-confirm')
    expect(await within(confirm).findByText("They'll lose access to: Website, Budget")).toBeInTheDocument()
    await user.click(within(confirm).getByTestId('project-departure-confirm-action'))
    await waitFor(() => expect(writes()).toEqual([{ method: 'DELETE', path: '/api/v1/projects/P/members/PM' }]))
  })

  it('an admin leaves from their own row, and the settings close', async () => {
    viewer.id = 'PA'
    const { user, onOpenChange, onLeftProject } = dialog()
    await screen.findByTestId('project-roster')
    await user.click(within(await openMenu(user, 'PA')).getByText('Leave project'))
    await user.click(await screen.findByTestId('project-departure-confirm-action'))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(onLeftProject).toHaveBeenCalled()
    expect(writes()).toEqual([{ method: 'POST', path: '/api/v1/projects/P/leave' }])
  })

  it('somebody who may not manage people sees them, and may only leave', async () => {
    viewer.id = 'PM'
    answers['/api/v1/projects/P/members'] = { ...(answers['/api/v1/projects/P/members'] as object), invitations: undefined, canManage: false }
    dialog()
    await screen.findByTestId('project-roster')
    expect(screen.queryByTestId('list-members-invite')).toBeNull()
    for (const name of ['PO', 'PA']) expect(within(rowOf(name)).queryByRole('button', { name: /^More/ })).toBeNull()
    expect(screen.getByTestId('roster-leave')).toHaveTextContent('Leave project')
  })

  it('says so when the people cannot be read', async () => {
    global.fetch = vi.fn(async () => new Response('{}', { status: 500 })) as never
    dialog()
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load list members')
  })

  it('keeps the name, colour, lists and delete under Admin', async () => {
    const { user } = dialog()
    expect(screen.queryByTestId('project-settings-name')).toBeNull()
    expect(screen.queryByTestId('project-settings-save')).toBeNull()
    await user.click(screen.getByRole('tab', { name: 'Admin' }))
    expect(screen.getByTestId('project-settings-save')).toBeInTheDocument()
    expect(screen.getByTestId('project-settings-name')).toHaveValue('Launch')
    expect(screen.getByTestId('project-settings-lists')).toBeInTheDocument()
    expect(screen.getByTestId('project-settings-delete')).toBeInTheDocument()
  })

  it('without the flag there are no tabs and nobody is asked for', async () => {
    flags.delete('project_members')
    dialog()
    expect(screen.getByTestId('project-settings-name')).toBeInTheDocument()
    expect(screen.queryByRole('tab')).toBeNull()
    expect(sent.map(({ path }) => path)).not.toContain('/api/v1/projects/P/members')
  })
})

describe('ADEV-1632 the board gear', () => {
  const gear = (lists: typeof LISTS) => {
    render(
      <ProjectBoard
        projectId="P"
        projectName="Launch"
        canEditSettings
        lists={lists as never}
        allTasks={[]}
        currentUser={{ id: 'PO' } as never}
        onUpdateTask={() => {}}
        onCreateTask={async () => null}
        listSettings={{ availableUsers: [], canEditList: () => true, onUpdate: vi.fn(), onDelete: vi.fn() } as never}
      />,
    )
    return userEvent.setup().click(screen.getByTestId('project-board-settings'))
  }

  it('opens project settings when the project has several lists, even with one of them on the board', async () => {
    await gear(LISTS)
    expect(await screen.findByTestId('project-settings-dialog')).toBeInTheDocument()
    expect(screen.queryByTestId('list-settings-open')).toBeNull()
  })

  it('still opens the list\'s settings when the project has one list, or the feature is off', async () => {
    await gear(LISTS.slice(0, 1))
    expect(await screen.findByTestId('list-settings-open')).toHaveTextContent('L1')
  })

  it('is as it was without the flag', async () => {
    flags.delete('project_members')
    await gear(LISTS)
    expect(await screen.findByTestId('list-settings-open')).toHaveTextContent('L1')
  })
})
