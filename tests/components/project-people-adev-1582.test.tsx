/**
 * ADEV-1582: the web's half of the access matrix in docs/specs/PROJECT_MEMBERSHIP.md, on the real
 * astrid-core and core's own words. Each name starts with its row. The people are the matrix's: PO
 * owns the project, PA is an admin of it and PM a member; LO owns the list, LA is its admin, LM a
 * guest on it alone, and PMLA is a project member who is also an admin of this one list.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const flags = vi.hoisted(() => new Set<string>())
vi.mock('@/contexts/feature-flag-context', () => ({ useFeatureFlags: () => ({ isEnabled: (key: string) => flags.has(key), isReady: true }) }))
const { toast } = vi.hoisted(() => ({ toast: vi.fn() }))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }))
vi.mock('@/hooks/use-sse-subscription', () => ({ useSSESubscription: vi.fn() }))

import { ListMembership } from '@/components/list-membership'
import { AccessChangeConfirm } from '@/components/projects/AccessChangeConfirm'
import { useMoveIntoProject } from '@/components/projects/MoveIntoProject'
import type { TaskList, User } from '@/types/task'

const person = (id: string) => ({ id, name: id, image: null, email: `${id.toLowerCase()}@example.test` })
const nameless = ({ email: _email, ...rest }: ReturnType<typeof person>) => rest
const LIST = { id: 'L1', name: 'Website', ownerId: 'LO', privacy: 'PRIVATE', projectId: 'P', listMembers: [] } as unknown as TaskList

const SEATS = [
  { ...person('LO'), role: 'owner', type: 'member' },
  { ...person('LA'), role: 'admin', type: 'member' },
  { ...person('LM'), role: 'member', type: 'member' },
  { ...person('PMLA'), role: 'admin', type: 'member' },
]
const projectMembers = (guest: boolean) => [
  { user: guest ? nameless(person('PO')) : person('PO'), projectRole: 'owner', role: 'admin' },
  { user: guest ? nameless(person('PA')) : person('PA'), projectRole: 'admin', role: 'admin' },
  { user: guest ? nameless(person('PM')) : person('PM'), projectRole: 'member', role: 'member' },
  { user: person('PMLA'), projectRole: 'member', role: 'admin' },
]
const seat = (userId: string, role: string) => ({ userId, role })
const PROJECT = {
  id: 'P', name: 'Launch', ownerId: 'PO', owner: person('PO'),
  members: [
    { ...seat('PA', 'admin'), user: person('PA') },
    { ...seat('PM', 'member'), user: person('PM') },
    { ...seat('PMLA', 'member'), user: person('PMLA') },
  ],
  lists: [
    { id: 'L1', name: 'Website', ownerId: 'LO', privacy: 'PRIVATE', listMembers: [seat('LA', 'admin'), seat('LM', 'member'), seat('PMLA', 'admin')] },
    { id: 'L2', name: 'Budget', ownerId: 'PO', privacy: 'PRIVATE', listMembers: [] },
  ],
}

let answers: Record<string, unknown>
let sent: Array<{ method: string; path: string; body?: unknown }>
const writes = () => sent.filter(({ method }) => method !== 'GET')

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.scrollIntoView ??= () => {}
})

beforeEach(() => {
  toast.mockClear()
  flags.clear()
  flags.add('project_mode').add('project_members')
  sent = []
  answers = {
    '/api/v1/lists/L1/members': { members: SEATS, projectMembers: projectMembers(false), project: { id: 'P', name: 'Launch', kind: 'ordinary' } },
    '/api/v1/projects/P/members': { members: [], invitations: [{ id: 'i1', email: 'new@example.test', role: 'member' }], canManage: true },
    '/api/v1/projects': { projects: [PROJECT] },
  }
  global.fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const path = String(input)
    const method = init?.method ?? 'GET'
    sent.push({ method, path, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) })
    return new Response(JSON.stringify(method === 'GET' ? answers[path] ?? {} : {}), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as never
})

const asGuest = () => {
  answers['/api/v1/lists/L1/members'] = { ...(answers['/api/v1/lists/L1/members'] as object), projectMembers: projectMembers(true) }
}
async function show(userId: string, { canEditSettings = false, onLeftProject = vi.fn(), onLeave = vi.fn() } = {}) {
  render(
    <ListMembership list={LIST} currentUser={person(userId) as unknown as User} canEditSettings={canEditSettings} onUpdate={vi.fn()} onLeave={onLeave} onLeftProject={onLeftProject} />,
  )
  await screen.findByTestId('project-roster')
  return { user: userEvent.setup(), onLeftProject, onLeave }
}
const group = (which: 'from-project' | 'only-on-list') => screen.getByTestId(`roster-${which}`)
const rowOf = (name: string) => screen.getAllByTestId('list-member-row').find(row => within(row).queryByText(name))!
const menuButton = (name: string) => within(rowOf(name)).queryByRole('button')
async function openMenu(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(menuButton(name)!)
  return screen.findByRole('menu')
}

describe('C. the roster', () => {
  it('R1 draws two groups, each person once, and says who is an admin of this list only', async () => {
    await show('PO')
    expect(within(group('from-project')).getByRole('heading')).toHaveTextContent('From Launch')
    expect(within(group('only-on-list')).getByRole('heading')).toHaveTextContent('Only on this list')
    for (const name of ['PO', 'PA', 'PM', 'PMLA']) expect(within(group('from-project')).getAllByText(name)).toHaveLength(1)
    for (const name of ['LO', 'LA', 'LM']) expect(within(group('only-on-list')).getAllByText(name)).toHaveLength(1)
    expect(within(group('only-on-list')).queryByText('PMLA')).toBeNull()
    expect(rowOf('PMLA')).toHaveTextContent('Admin on this list')
    expect(rowOf('PM')).not.toHaveTextContent('Admin on this list')
  })

  it('R2, R8 a guest sees names, no address of theirs, nothing to change, and no project invitations', async () => {
    asGuest()
    await show('LM')
    expect(rowOf('PM')).not.toHaveTextContent('@')
    expect(rowOf('PMLA')).toHaveTextContent('pmla@example.test')
    expect(screen.queryByTestId('list-members-invite')).toBeNull()
    for (const name of ['PO', 'PM', 'PMLA', 'LA']) expect(menuButton(name)).toBeNull()
    expect(screen.queryByText('new@example.test')).toBeNull()
    expect(sent.map(({ path }) => path)).not.toContain('/api/v1/projects/P/members')
  })

  it('R5 a list admin is offered no way to take a project person off the one list', async () => {
    asGuest()
    const { user } = await show('LA', { canEditSettings: true })
    const menu = await openMenu(user, 'PM')
    expect(within(menu).queryByText(/remove/i)).toBeNull()
  })

  it('R6 a list admin makes a project member an admin of this list, and a member again', async () => {
    asGuest()
    const { user } = await show('LA', { canEditSettings: true })
    await user.click(within(await openMenu(user, 'PM')).getByRole('menuitemcheckbox', { name: 'Admin on this list' }))
    await waitFor(() => expect(writes()).toEqual([{ method: 'PUT', path: '/api/v1/lists/L1/members/PM', body: { role: 'admin' } }]))
    const item = within(await openMenu(user, 'PMLA')).getByRole('menuitemcheckbox', { name: 'Admin on this list' })
    expect(item).toBeChecked()
    await user.click(item)
    await waitFor(() => expect(writes()[1]).toEqual({ method: 'PUT', path: '/api/v1/lists/L1/members/PMLA', body: { role: 'member' } }))
  })

  it('without the flag, and on a list in no project, the tab is as it was', async () => {
    flags.delete('project_members')
    render(<ListMembership list={LIST} currentUser={person('LM') as unknown as User} canEditSettings={false} onUpdate={vi.fn()} onLeave={vi.fn()} />)
    expect(await screen.findByText('LA')).toBeInTheDocument()
    expect(screen.queryByTestId('project-roster')).toBeNull()
    expect(screen.getByRole('button', { name: 'Leave List' })).toBeInTheDocument()
  })
})

describe('adding somebody asks where', () => {
  const invite = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByTestId('list-members-invite'))
    await user.type(screen.getByLabelText(/email address/i), 'ann@example.test')
  }

  it('only this list is chosen first', async () => {
    const { user } = await show('PO', { canEditSettings: true })
    await invite(user)
    expect(screen.getByTestId('invite-where-list')).toBeChecked()
    expect(screen.getByText(/They'll see every list in Launch, including lists added later/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Send Invitation' }))
    await waitFor(() => expect(writes()).toEqual([{ method: 'POST', path: '/api/v1/lists/L1/members', body: { email: 'ann@example.test', role: 'member' } }]))
  })

  it('the whole project adds them to the project', async () => {
    const { user } = await show('PA', { canEditSettings: true })
    await invite(user)
    await user.click(screen.getByTestId('invite-where-project'))
    await user.click(screen.getByRole('button', { name: 'Send Invitation' }))
    await waitFor(() => expect(writes()).toEqual([{ method: 'POST', path: '/api/v1/projects/P/members', body: { email: 'ann@example.test', role: 'member' } }]))
  })

  it('B1 a list admin with no project role is not offered the project', async () => {
    asGuest()
    const { user } = await show('LA', { canEditSettings: true })
    await user.click(screen.getByTestId('list-members-invite'))
    expect(screen.queryByTestId('invite-where-project')).toBeNull()
  })

  it('I3, I5 a project invitation waits in the project group, where its role is changed or it is cancelled', async () => {
    const { user } = await show('PO', { canEditSettings: true })
    expect(await within(group('from-project')).findByText('new@example.test')).toBeInTheDocument()
    await user.click(within(await openMenu(user, 'new@example.test')).getByText('Make Admin'))
    await waitFor(() => expect(writes()).toEqual([{ method: 'PATCH', path: '/api/v1/projects/P/invitations/i1', body: { role: 'admin' } }]))
    await user.click(within(await openMenu(user, 'new@example.test')).getByText('Cancel'))
    await waitFor(() => expect(writes()[1]).toEqual({ method: 'DELETE', path: '/api/v1/projects/P/invitations/i1' }))
  })
})

describe('D. losing access', () => {
  it('L1 removing a member names the lists they lose', async () => {
    const { user } = await show('PO', { canEditSettings: true })
    await user.click(within(await openMenu(user, 'PM')).getByText('Remove from Launch'))
    const dialog = await screen.findByTestId('project-departure-confirm')
    expect(await within(dialog).findByText("They'll lose access to: Website, Budget")).toBeInTheDocument()
    expect(within(dialog).queryByRole('checkbox')).toBeNull()
    await user.click(within(dialog).getByTestId('project-departure-confirm-action'))
    await waitFor(() => expect(writes()).toEqual([{ method: 'DELETE', path: '/api/v1/projects/P/members/PM' }]))
  })

  it('L2, L3 removing somebody with a seat names where they stay, and offers to take them off there too', async () => {
    const { user } = await show('PO', { canEditSettings: true })
    await user.click(within(await openMenu(user, 'PMLA')).getByText('Remove from Launch'))
    const dialog = await screen.findByTestId('project-departure-confirm')
    expect(await within(dialog).findByText("They'll still be on: Website")).toBeInTheDocument()
    expect(within(dialog).getByText("They'll lose access to: Budget")).toBeInTheDocument()
    await user.click(within(dialog).getByRole('checkbox', { name: 'Remove from those too' }))
    await user.click(within(dialog).getByTestId('project-departure-confirm-action'))
    await waitFor(() => expect(writes()).toEqual([{ method: 'DELETE', path: '/api/v1/projects/P/members/PMLA?alsoFromLists=true' }]))
  })

  it('L8 a project member leaves the project, not the list, and is told what they keep', async () => {
    const { user, onLeftProject, onLeave } = await show('PMLA')
    expect(screen.queryByRole('button', { name: 'Leave List' })).toBeNull()
    await user.click(screen.getByTestId('roster-leave'))
    const dialog = await screen.findByTestId('project-departure-confirm')
    expect(dialog).toHaveTextContent('Leave "Launch"?')
    expect(await within(dialog).findByText("You'll still be on: Website")).toBeInTheDocument()
    await user.click(within(dialog).getByTestId('project-departure-confirm-action'))
    await waitFor(() => expect(onLeftProject).toHaveBeenCalled())
    expect(writes()).toEqual([{ method: 'POST', path: '/api/v1/projects/P/leave' }])
    expect(onLeave).not.toHaveBeenCalled()
  })

  it('a guest still leaves the list, and the project\'s owner is offered no way out', async () => {
    asGuest()
    const { user, onLeave } = await show('LM')
    await user.click(screen.getByTestId('roster-leave'))
    await user.click(within(await screen.findByTestId('list-leave-confirm')).getByRole('button', { name: 'Leave List' }))
    expect(onLeave).toHaveBeenCalled()
  })

  it('B3 the project\'s owner is offered no way to leave it', async () => {
    await show('PO')
    expect(screen.queryByTestId('roster-leave')).toBeNull()
    expect(menuButton('PO')).toBeNull()
  })

  it('L10 deleting the project says how many people lose its lists', async () => {
    render(<AccessChangeConfirm question={{ kind: 'delete', projectId: 'P' }} open detail="Delete?" confirmLabel="Delete" onCancel={vi.fn()} onConfirm={vi.fn()} />)
    // PO keeps Budget and loses Website; PMLA keeps Website and loses Budget.
    expect(await screen.findByTestId('access-change-line')).toHaveTextContent('People who will lose access to its lists: 4')
  })
})

describe('E. moving lists', () => {
  const onConfirm = vi.fn()
  beforeEach(() => onConfirm.mockClear())

  it('M2, M8 a list moved out names exactly the people who lose it, and waits until it can', async () => {
    let release = () => {}
    const waiting = new Promise<void>(resolve => { release = resolve })
    const real = global.fetch
    global.fetch = vi.fn(async (...args: Parameters<typeof fetch>) => { await waiting; return real(...args) }) as never
    render(<AccessChangeConfirm question={{ kind: 'move', list: LIST, toProjectId: null }} open detail="Remove?" confirmLabel="Confirm" onCancel={vi.fn()} onConfirm={onConfirm} />)
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled()
    release()
    expect(await screen.findByTestId('access-change-line')).toHaveTextContent('Will lose access: PO, PA, PM')
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeEnabled()
  })

  it('a move whose people cannot be read is not confirmed', async () => {
    global.fetch = vi.fn(async () => new Response('{}', { status: 500 })) as never
    render(<AccessChangeConfirm question={{ kind: 'move', list: LIST, toProjectId: null }} open detail="Remove?" confirmLabel="Confirm" onCancel={vi.fn()} onConfirm={onConfirm} />)
    expect(await screen.findByText("Couldn't move this list")).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled()
  })

  function Mover({ list, onMove }: { list: TaskList; onMove: () => void }) {
    const { ask, confirm } = useMoveIntoProject(onMove)
    return <><button onClick={() => ask({ list, project: { id: 'P', name: 'Launch' } })}>Move</button>{confirm}</>
  }
  const HOME = { ...LIST, id: 'L9', name: 'Home', ownerId: 'PO', projectId: null } as TaskList

  it('M1 a list moved in names who gains it, and moves only when agreed', async () => {
    answers['/api/v1/lists/L9/members'] = { members: [{ ...person('PO'), role: 'owner', type: 'member' }], projectMembers: [] }
    const onMove = vi.fn()
    const user = userEvent.setup()
    render(<Mover list={HOME} onMove={onMove} />)
    await user.click(screen.getByText('Move'))
    const dialog = await screen.findByTestId('move-into-project-confirm')
    expect(dialog).toHaveTextContent('Will get access: PA, PM, PMLA')
    expect(onMove).not.toHaveBeenCalled()
    await user.click(within(dialog).getByTestId('move-into-project-confirm-action'))
    expect(onMove).toHaveBeenCalledTimes(1)
  })

  it('a list nobody gains or loses moves at once, as every list does without the flag', async () => {
    answers['/api/v1/projects'] = { projects: [{ ...PROJECT, members: [] }] }
    answers['/api/v1/lists/L9/members'] = { members: [{ ...person('PO'), role: 'owner', type: 'member' }], projectMembers: [] }
    const onMove = vi.fn()
    const user = userEvent.setup()
    const { unmount } = render(<Mover list={HOME} onMove={onMove} />)
    await user.click(screen.getByText('Move'))
    await waitFor(() => expect(onMove).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('move-into-project-confirm')).toBeNull()
    unmount()

    flags.delete('project_members')
    sent = []
    render(<Mover list={HOME} onMove={onMove} />)
    await user.click(screen.getByText('Move'))
    expect(onMove).toHaveBeenCalledTimes(2)
    expect(sent).toEqual([])
  })
})
