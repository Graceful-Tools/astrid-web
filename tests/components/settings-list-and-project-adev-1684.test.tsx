/**
 * ADEV-1684: project settings has the list's whole Members tab and its agents tab, as the same
 * components. What must be true of both runs once for a list and once for a project; what is only
 * one's own is said apart. On the real astrid-core and core's words.
 *
 * PO owns the project and its lists. "Claude" is a shared agent, "Mine" is PO's own.
 */
import React from 'react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('@/contexts/feature-flag-context', () => ({ useFeatureFlags: () => ({ isEnabled: () => true, isReady: true }) }))
vi.mock('@/lib/brand/capabilities', async importOriginal => {
  const { CAPABILITIES } = await importOriginal<typeof import('@/lib/brand/capabilities')>()
  return { CAPABILITIES: { ...CAPABILITIES, integrationCustomAgents: true, projectMode: true } }
})
vi.mock('@/hooks/use-sse-subscription', () => ({ useSSESubscription: vi.fn() }))

import { ListMembership } from '@/components/list-membership'
import { ListAgentsSettings } from '@/components/list-settings/ListAgentsSettings'
import { __clearLoadedProjectsCache } from '@/lib/client-projects'
import { defaultOrchestrationPolicy } from '@/lib/orchestration-policy'
import type { TaskList, User } from '@/types/task'

const user = (id: string, extra: object = {}) => ({ id, name: id, image: null, email: `${id.toLowerCase()}@example.test`, ...extra })
const CLAUDE = user('Claude', { isAIAgent: true, aiAgentType: 'claude' })
const MINE = user('Mine', { isAIAgent: true, agent: { owner: { id: 'PO' } } })
const PO = user('PO')
const PM = user('PM')

const LIST = { id: 'L1', name: 'Website', ownerId: 'PO', owner: PO, privacy: 'SHARED', projectId: 'P', listMembers: [] } as unknown as TaskList
const OTHER = { ...LIST, id: 'L2', name: 'Budget' } as TaskList
const PROJECT = { id: 'P', name: 'Launch' }

type Agent = typeof CLAUDE
/** Where each agent is: on the one list, in the project, or nowhere. */
let onList: Agent[]
let inProject: Agent[]
let sent: Array<{ method: string; path: string; body?: unknown }>
const writes = () => sent.filter(({ method }) => method !== 'GET')

function answer(path: string): unknown {
  const people = [{ user: PO, role: 'owner' }, { user: PM, role: 'member' }, ...inProject.map(agent => ({ user: agent, role: 'member' }))]
  const policy = { projectId: 'P', project: null, effective: defaultOrchestrationPolicy() }
  switch (path) {
    case '/api/v1/projects/P/members':
      return { members: people, invitations: [], canManage: true, canAddOwnAgent: true }
    case '/api/v1/lists/L1/members':
      return {
        members: [{ ...PO, role: 'owner', type: 'member' }, ...onList.map(agent => ({ ...agent, role: 'member', type: 'member' }))],
        projectMembers: people.map(({ user: person, role }) => ({ user: person, projectRole: role, role })),
        project: { ...PROJECT, kind: 'ordinary' },
      }
    case '/api/v1/lists/L1':
      return { list: { ...LIST, listMembers: onList.map(agent => ({ userId: agent.id, role: 'member', user: agent })) } }
    case '/api/v1/custom-agents/agents':
      return {
        agents: [{
          ...MINE,
          lists: onList.includes(MINE) ? [{ id: 'L1', workFrom: 'onlyMe' }] : [],
          projects: inProject.includes(MINE) ? [{ id: 'P', workFrom: 'onlyMe' }] : [],
        }],
      }
    case '/api/v1/projects/P/orchestration-policy': return { ...policy, canEdit: true }
    case '/api/v1/lists/L1/orchestration-policy': return { ...policy, listId: 'L1', list: null, canEdit: { list: true, project: true } }
    case '/api/v1/projects/P/goals': return { goals: [{ id: 'g1', statement: 'Ship it' }], guardrails: [], canEdit: true }
    case '/api/v1/projects/P/agents':
    case '/api/v1/lists/L1/agents':
      return { roster: { expectedIntervalSeconds: 1800, readyWait: null, agents: [{ agent: CLAUDE, lastSeenAt: new Date().toISOString(), state: 'active', heldTask: null }] } }
    case '/api/v1/lists': return { lists: [LIST, OTHER] }
    case '/api/v1/projects': return { projects: [{ ...PROJECT, key: 'LNCH', ownerId: 'PO', members: [], lists: [LIST, OTHER] }] }
    case '/api/v1/users/search': return { users: [CLAUDE, MINE] }
    default: return {}
  }
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.scrollIntoView ??= () => {}
})

beforeEach(() => {
  __clearLoadedProjectsCache()
  onList = []
  inProject = []
  sent = []
  global.fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const path = String(input).split('?')[0]
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    sent.push({ method, path, ...(body ? { body } : {}) })
    const seats = path.startsWith('/api/v1/projects/P/members') ? inProject : onList
    if (method === 'POST' && path.endsWith('/members')) seats.push([CLAUDE, MINE].find(agent => agent.email === body.email)!)
    if (method === 'DELETE') seats.splice(seats.findIndex(agent => path.endsWith(`/${agent.id}`)), 1)
    return new Response(JSON.stringify(method === 'GET' ? answer(path) : {}), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as never
})

/** The list as its settings hold it: what the tab hands back becomes the list. */
function ListTab() {
  const [list, setList] = React.useState(LIST)
  return <ListMembership list={list} currentUser={PO as unknown as User} canEditSettings onUpdate={setList} onLeave={vi.fn()} />
}

const PLACES = [
  { place: 'a list', members: '/api/v1/lists/L1/members', workFrom: { workFrom: { L1: 'everyoneOnList' } }, everyone: 'Everyone on this list', tab: () => <ListTab /> },
  {
    place: 'a project',
    members: '/api/v1/projects/P/members',
    workFrom: { projectWorkFrom: { P: 'everyoneOnList' } },
    everyone: "Everyone on the project's lists",
    tab: () => <ListMembership project={PROJECT} currentUser={PO as unknown as User} />,
  },
]
const shared = () => screen.getByTestId('shared-agents')
const mine = () => screen.getByTestId('my-list-agents')
const following = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

describe.each(PLACES)('the Members tab of $place', ({ members, workFrom, everyone, tab }) => {
  it('has the people, the shared agents and your own agents, in that order', async () => {
    render(tab())
    const people = await screen.findByTestId('project-roster')
    await waitFor(() => expect(within(shared()).getByText('Claude')).toBeInTheDocument())
    await waitFor(() => expect(within(mine()).getByText('Mine')).toBeInTheDocument())
    expect(within(people).getByText('PM')).toBeInTheDocument()
    expect(screen.getByTestId('list-members-invite')).toBeInTheDocument()
    // Your own agents are in their own section and nowhere else.
    expect(within(shared()).queryByText('Mine')).toBeNull()
    expect(following(people, shared())).toBe(true)
    expect(following(shared(), mine())).toBe(true)
  })

  it('adds a shared agent and takes it out again', async () => {
    const pointer = userEvent.setup()
    render(tab())
    await waitFor(() => expect(shared()).toBeInTheDocument())
    await pointer.click(within(shared()).getByRole('button', { name: 'Add Agent' }))
    const remove = await within(shared()).findByRole('button', { name: 'Remove Agent' })
    expect(writes()).toEqual([{ method: 'POST', path: members, body: { email: CLAUDE.email, role: 'member' } }])
    // It is among the people too.
    await waitFor(() => expect(within(screen.getByTestId('project-roster')).getByText('Claude')).toBeInTheDocument())

    await pointer.click(remove)
    expect(await within(shared()).findByRole('button', { name: 'Add Agent' })).toBeInTheDocument()
    expect(writes()[1]).toEqual({ method: 'DELETE', path: `${members}/Claude` })
  })

  it('adds your own agent, and asks who may give it work', async () => {
    const pointer = userEvent.setup()
    render(tab())
    await waitFor(() => expect(mine()).toBeInTheDocument())
    await pointer.click(within(mine()).getByRole('button', { name: 'Add Agent' }))
    const choice = await within(mine()).findByTestId('agent-work-from')
    expect(writes()).toEqual([{ method: 'POST', path: members, body: { email: MINE.email, role: 'member' } }])
    expect(choice).toHaveTextContent('Only me')

    await pointer.click(choice)
    await pointer.click(await screen.findByRole('option', { name: everyone }))
    await waitFor(() => expect(writes()[1]).toEqual({ method: 'PATCH', path: '/api/v1/custom-agents/agents/Mine', body: workFrom }))
  })
})

describe('what is only a list\'s', () => {
  it('a project has no privacy choice and no Leave List', async () => {
    render(PLACES[1].tab())
    await waitFor(() => expect(mine()).toBeInTheDocument())
    expect(screen.queryByText('Make List Public')).toBeNull()
    expect(screen.queryByRole('button', { name: /leave/i })).toBeNull()
  })

  it('an agent from the project is with its people, says so, and has no Remove on the list', async () => {
    inProject = [CLAUDE, MINE]
    render(<ListTab />)
    const group = await screen.findByTestId('roster-from-project')
    expect(within(group).getByText('From Launch')).toBeInTheDocument()
    for (const name of ['Claude', 'Mine']) expect(within(group).getByText(name)).toBeInTheDocument()
    for (const section of [shared, mine]) {
      await waitFor(() => expect(section()).toHaveTextContent('This agent is here through the project. Remove it from the project instead.'))
      expect(within(section()).queryByRole('button', { name: /(add|remove) agent/i })).toBeNull()
    }
    expect(within(mine()).queryByTestId('agent-work-from')).toBeNull()
  })

  it('a project member who does not run it brings their own agents, and no shared ones', async () => {
    const all = answer
    vi.mocked(global.fetch).mockImplementation((async (input: string) => {
      const path = String(input).split('?')[0]
      const body = all(path) as object
      return new Response(JSON.stringify(path === '/api/v1/projects/P/members' ? { ...body, canManage: false } : body), { status: 200 })
    }) as never)
    render(<ListMembership project={PROJECT} currentUser={PM as unknown as User} />)
    await waitFor(() => expect(mine()).toBeInTheDocument())
    expect(screen.queryByTestId('shared-agents')).toBeNull()
    expect(screen.getByTestId('roster-leave')).toHaveTextContent('Leave project')
  })
})

describe('the agents tab', () => {
  const list = (lists: TaskList[] = [LIST, OTHER]) => ({
    'a list': <ListAgentsSettings list={lists[0]} canEditSettings onUpdate={vi.fn()} currentUserId="PO" />,
    'a project': <ListAgentsSettings project={{ id: 'P', key: 'LNCH' }} lists={lists} canEditSettings />,
  })

  it.each(['a list', 'a project'] as const)('of %s has the same sections in the same order', async place => {
    render(list()[place])
    const sections = [
      await screen.findByTestId('list-board-statuses'),
      await screen.findByTestId('list-board-rows'),
      await screen.findByTestId('list-agents-goals'),
      await screen.findByTestId('list-agents-judged'),
      await screen.findByText('AI Agent'),
      await screen.findByTestId('agent-roster-row'),
      await screen.findByText('Agent policy'),
    ]
    for (let index = 1; index < sections.length; index += 1) expect(following(sections[index - 1], sections[index])).toBe(true)
    expect(await screen.findByDisplayValue('LNCH')).toBeInTheDocument()
    expect(await screen.findByDisplayValue('Ship it')).toBeInTheDocument()
    expect(await screen.findByTestId('orchestration-project-merge')).toBeInTheDocument()
  })

  it('a project leaves out what only makes sense for one list', async () => {
    render(list()['a project'])
    await screen.findByTestId('orchestration-project-merge')
    expect(screen.queryByTestId('list-project-picker')).toBeNull()
    expect(screen.queryByText('Disable Board')).toBeNull()
    expect(screen.queryByText('Run a loop for this list')).toBeNull()
    expect(screen.queryByTestId('orchestration-policy-list')).toBeNull()
    expect(screen.queryByTestId('orchestration-policy-effective')).toBeNull()
  })

  it('an AI agent choice for a project is saved on each of its lists, with that list\'s other choices kept', async () => {
    const pointer = userEvent.setup()
    const claude = { ...LIST, aiAgentConfig: { enabledTypes: ['claude'], defaultAgentId: 'a1' } } as TaskList
    render(list([claude, { ...OTHER, aiAgentConfig: { enabledTypes: [], defaultAgentId: null, allowMemberAssignment: true } } as TaskList])['a project'])
    const row = await screen.findByTestId('member-agent-assignment')
    // One list has it on and the other off, and the screen says so rather than picking one.
    expect(row).toHaveTextContent('Different on each list')
    await pointer.click(within(row).getByRole('switch'))
    await waitFor(() => expect(writes()).toEqual([
      { method: 'PUT', path: '/api/v1/lists/L1', body: { aiAgentsEnabled: ['claude'], aiAgentConfig: { enabledTypes: ['claude'], defaultAgentId: 'a1', allowMemberAssignment: true } } },
      { method: 'PUT', path: '/api/v1/lists/L2', body: { aiAgentsEnabled: [], aiAgentConfig: { enabledTypes: [], defaultAgentId: null, allowMemberAssignment: true } } },
    ]))
    expect(row).not.toHaveTextContent('Different on each list')
    expect(within(row).getByRole('switch')).toHaveAttribute('aria-checked', 'true')
  })

  it('a list that would not take the choice keeps what it had, and the screen shows that', async () => {
    const pointer = userEvent.setup()
    const real = vi.mocked(global.fetch).getMockImplementation()!
    vi.mocked(global.fetch).mockImplementation((async (input: string, init?: RequestInit) =>
      init?.method === 'PUT' && String(input).endsWith('/L2') ? new Response('{}', { status: 403 }) : real(input, init)) as never)
    render(list()['a project'])
    const row = await screen.findByTestId('agent-claim-required')
    await pointer.click(within(row).getByRole('switch'))
    await waitFor(() => expect(row).toHaveTextContent('Different on each list'))
  })
})
