/**
 * ADEV-1381 — "Jon's Claude" on the web: named and explained in the picker, set up from the Connect
 * dialog, and added to a list by its owner.
 */
import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PersonChoice } from '@/components/person-choice'
import { ConnectAgentDialog } from '@/components/Settings/ConnectionFlows'
import { ProfileImage } from '@/components/ui/profile-image'
import { MyListAgents } from '@/components/list-admin/MyListAgents'
import { isAssignable, sortAssignableUsers, type AssignableUser } from '@/lib/assignable-users'

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), del: vi.fn(), call: vi.fn(), toastError: vi.fn() }))
const capabilities = vi.hoisted(() => ({ integrationMcp: true, integrationCustomAgents: true }))
vi.mock('@/lib/brand/capabilities', () => ({ CAPABILITIES: capabilities }))
vi.mock('@/hooks/use-toast', () => ({ toast: { error: api.toastError } }))
vi.mock('@/lib/api', () => ({ apiGet: api.get, apiPost: api.post, apiDelete: api.del, apiCall: api.call }))

const answers = (body: unknown) => ({ json: async () => body })

const agentUser = (id: string, agent: Partial<NonNullable<AssignableUser['agent']>>): AssignableUser => ({
  id,
  name: 'stored name',
  email: `${id}@example.test`,
  isAIAgent: true,
  isConnected: true,
  isOnList: true,
  agent: {
    kind: 'claude',
    owner: { id: 'jon', name: 'Jon' },
    name: { key: 'agents.personal.name', owner: 'Jon', agent: 'Claude' },
    isMine: false,
    canAssign: true,
    ...agent,
  },
})
const refused = { canAssign: false, reason: { code: 'ownerOnly' as const, key: 'agents.personal.only_owner', owner: 'Jon' } }

beforeEach(() => {
  vi.clearAllMocks()
  capabilities.integrationCustomAgents = true
})

describe('a personal agent in the picker', () => {
  for (const size of ['sheet', 'menu'] as const) {
    it(`${size}: is named for its owner`, () => {
      render(<PersonChoice user={agentUser('a', {})} size={size} detail="AI agent" />)
      expect(screen.getByText("Jon's Claude")).toBeInTheDocument()
      expect(screen.getByText('AI agent')).toBeInTheDocument()
    })

    it(`${size}: one the viewer cannot use says core's reason, with nothing to connect`, () => {
      render(<PersonChoice user={agentUser('a', refused)} size={size} />)
      expect(screen.getByText('Only Jon can give work to this agent')).toBeInTheDocument()
      expect(screen.queryByRole('link')).not.toBeInTheDocument()
    })
  }

  it('a chosen name is shown with whose it is', () => {
    render(<PersonChoice user={agentUser('a', { name: { chosen: 'Rex' } })} size="sheet" detail="AI agent" />)
    expect(screen.getByText('Rex')).toBeInTheDocument()
    expect(screen.getByText("Jon's agent")).toBeInTheDocument()
  })

  it('cannot be given a task when core says no', () => {
    expect(isAssignable(agentUser('a', refused))).toBe(false)
    expect(isAssignable(agentUser('a', {}))).toBe(true)
  })

  it("the viewer's own comes before other agents", () => {
    const users = [agentUser('theirs', {}), agentUser('mine', { isMine: true })]
    expect(sortAssignableUsers(users, 'me').map(user => user.id)).toEqual(['mine', 'theirs'])
  })
})

describe('an agent\'s icon in the members list', () => {
  it('is fetched as it is: the image optimizer refuses an SVG, which left a letter there', () => {
    render(<ProfileImage src="/api/v1/agent-icon/claude" alt="Jon's Claude" />)
    expect(new URL(screen.getByRole('img').getAttribute('src')!, 'http://localhost').pathname).toBe('/api/v1/agent-icon/claude')
  })
})

describe('Connect asks whose agent it is', () => {
  const open = () => {
    const onChanged = vi.fn()
    render(<ConnectAgentDialog open onOpenChange={() => {}} agent={{ mailbox: 'claude', label: 'Claude' }} onChanged={onChanged} />)
  }

  it('"Just mine" makes the agent and goes straight to the steps', async () => {
    api.get.mockResolvedValue(answers({ agents: [] }))
    api.post.mockResolvedValue(answers({ agent: { name: "Jon's Claude" } }))
    open()
    fireEvent.click(await screen.findByTestId('connect-just-mine'))
    expect(await screen.findByTestId('connection-steps')).toBeInTheDocument()
    expect(api.post).toHaveBeenCalledWith('/api/v1/custom-agents/register', { kind: 'claude' })
    expect(screen.getByTestId('connection-works-as')).toHaveTextContent("Works as Jon's Claude")
  })

  it('the shared agent goes to the same steps and makes nothing', async () => {
    api.get.mockResolvedValue(answers({ agents: [] }))
    open()
    fireEvent.click(await screen.findByTestId('connect-shared'))
    expect(await screen.findByTestId('connection-steps')).toBeInTheDocument()
    expect(screen.getByTestId('connection-works-as')).toHaveTextContent('claude@')
    expect(api.post).not.toHaveBeenCalled()
  })

  it('does not ask somebody who has one of that kind', async () => {
    api.get.mockResolvedValue(answers({ agents: [{ name: "Jon's Claude", kind: 'claude' }] }))
    open()
    expect(await screen.findByTestId('connection-steps')).toBeInTheDocument()
    expect(screen.queryByTestId('connect-just-mine')).not.toBeInTheDocument()
  })

  it('stays on the question and says so when the agent could not be made', async () => {
    api.get.mockResolvedValue(answers({ agents: [] }))
    api.post.mockRejectedValue(new Error('no'))
    open()
    fireEvent.click(await screen.findByTestId('connect-just-mine'))
    await waitFor(() => expect(api.toastError).toHaveBeenCalled())
    expect(screen.queryByTestId('connection-steps')).not.toBeInTheDocument()
  })

  it('shows the steps at once where personal agents are off', () => {
    capabilities.integrationCustomAgents = false
    open()
    expect(screen.getByTestId('connection-steps')).toBeInTheDocument()
    expect(api.get).not.toHaveBeenCalled()
  })
})

describe('your agents in a list\'s settings', () => {
  const mine = (lists: object[]) => answers({ agents: [{ id: 'a1', email: 'a1@example.test', name: "Jon's Claude", image: null, lists }] })

  it('adds the agent to the list', async () => {
    api.get.mockResolvedValueOnce(mine([])).mockResolvedValue(mine([{ id: 'list-1', workFrom: 'onlyMe' }]))
    api.post.mockResolvedValue(answers({}))
    const onMembersChanged = vi.fn()
    render(<MyListAgents subject={{ for: 'list', id: 'list-1' }} onMembersChanged={onMembersChanged} />)
    expect(await screen.findByText("Jon's Claude")).toBeInTheDocument()
    expect(screen.queryByTestId('agent-work-from')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Add Agent' }))
    expect(await screen.findByTestId('agent-work-from')).toHaveTextContent('Only me')
    expect(api.post).toHaveBeenCalledWith('/api/v1/lists/list-1/members', { email: 'a1@example.test', role: 'member' })
    expect(onMembersChanged).toHaveBeenCalledOnce()
  })

  it('takes it off, and says so when that failed', async () => {
    api.get.mockResolvedValue(mine([{ id: 'list-1', workFrom: 'everyoneOnList' }]))
    api.del.mockRejectedValue(new Error('no'))
    const onMembersChanged = vi.fn()
    render(<MyListAgents subject={{ for: 'list', id: 'list-1' }} onMembersChanged={onMembersChanged} />)
    expect(await screen.findByTestId('agent-work-from')).toHaveTextContent('Everyone on this list')
    fireEvent.click(screen.getByRole('button', { name: 'Remove Agent' }))
    await waitFor(() => expect(api.toastError).toHaveBeenCalled())
    expect(api.del).toHaveBeenCalledWith('/api/v1/lists/list-1/members/a1')
    expect(onMembersChanged).not.toHaveBeenCalled()
  })

  it('draws nothing for a person with no agent of their own', async () => {
    api.get.mockResolvedValue(answers({ agents: [] }))
    const { container } = render(<MyListAgents subject={{ for: 'list', id: 'list-1' }} onMembersChanged={() => {}} />)
    await waitFor(() => expect(api.get).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })
})
