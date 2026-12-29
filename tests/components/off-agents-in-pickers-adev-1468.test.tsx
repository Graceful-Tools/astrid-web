/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1468: an agent the viewer turned Off was still offered on a shared list. The search route's
 * member query returned it with no `isAIAgent`, so every picker drew it as a person.
 *
 * The pickers here are fed by the real search route over one roster, on a list Olive owns and Vic
 * is looking at, so a change on either side of the wire shows up.
 */
import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NextRequest } from 'next/server'
import { agentEmail } from '@/lib/brand/agent-emails'
import type { TaskList, User } from '@/types/task'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findMany: vi.fn(), findUnique: vi.fn() },
    taskList: { findMany: vi.fn() },
    task: { findFirst: vi.fn(), findUnique: vi.fn() },
  },
}))
vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {}
  class ForbiddenError extends Error {}
  return {
    authenticateAPI: vi.fn(), requireScopes: vi.fn(),
    getDeprecationWarning: vi.fn(() => null), UnauthorizedError, ForbiddenError,
  }
})
vi.mock('@/lib/ai/agent-execution-mode', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/ai/agent-execution-mode')>()),
  getAgentExecutionModes: vi.fn(async () => ({ claude: 'polling', gemini: 'off', copilot: 'polling' })),
}))
vi.mock('@/lib/ai/assignable-agents', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/ai/assignable-agents')>()),
  // As in production, an Off agent is also a not-connected one.
  getNotConnectedAgentEmails: vi.fn(async () => [agentEmail('gemini'), agentEmail('copilot')]),
}))

import { GET } from '@/app/api/v1/users/search/route'
import { prisma } from '@/lib/prisma'
import { authenticateAPI } from '@/lib/api-auth-middleware'
import { PriorityAssigneePicker } from '@/components/priority-assignee-picker'
import { UserPicker } from '@/components/user-picker'
import { DefaultTaskSettingsSection } from '@/components/list-admin/DefaultTaskSettingsSection'

const LIST = 'shared-list'

interface Row {
  id: string; name: string; email: string; image: null
  isAIAgent: boolean; isActive: boolean; aiAgentType: string | null
  ownedLists: Array<{ id: string }>; listMemberships: Array<{ listId: string }>
}
const row = (id: string, name: string, email: string, over: Partial<Row> = {}): Row => ({
  id, name, email, image: null, isAIAgent: false, isActive: true, aiAgentType: null,
  ownedLists: [], listMemberships: [{ listId: LIST }], ...over,
})
const agentRow = (mailbox: string, name: string, aiAgentType = 'coding_agent') =>
  row(mailbox, name, agentEmail(mailbox), { isAIAgent: true, aiAgentType })

const viewer = row('vic', 'Vic Viewer', 'vic@example.test')
const roster = [
  row('olive', 'Olive Owner', 'olive@example.test', { ownedLists: [{ id: LIST }], listMemberships: [] }),
  viewer,
  row('pat', 'Pat Person', 'pat@example.test'),
  agentRow('claude', 'Connected Claude'),
  agentRow('gemini', 'Off Gemini'),
  agentRow('copilot', 'Disconnected Copilot'),
  agentRow('astrid', 'House Assistant', 'astrid_agent'),
]
let rows: Row[] = roster

/** Enough of Prisma's `where` to answer the route's queries from the roster. */
function matches(record: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, want]) => {
    if (key === 'AND') return (want as Record<string, unknown>[]).every(w => matches(record, w))
    if (key === 'OR') return (want as Record<string, unknown>[]).some(w => matches(record, w))
    const value = record[key]
    if (want === null || typeof want !== 'object') return value === want
    const filter = want as { in?: unknown[]; contains?: string; some?: Record<string, unknown> }
    if (filter.in) return filter.in.includes(value)
    if (filter.contains !== undefined) return String(value).toLowerCase().includes(filter.contains.toLowerCase())
    if (filter.some) return (value as Record<string, unknown>[]).some(v => matches(v, filter.some!))
    throw new Error(`unsupported filter on ${key}: ${JSON.stringify(want)}`)
  })
}

type FindMany = { where: Record<string, unknown>; select: Record<string, boolean>; take?: number }

beforeEach(() => {
  vi.clearAllMocks()
  rows = roster
  vi.mocked(authenticateAPI).mockResolvedValue({
    userId: viewer.id, source: 'session', scopes: ['*'], isAIAgent: false,
    user: { id: viewer.id, email: viewer.email, name: viewer.name, isAIAgent: false },
  } as never)
  vi.mocked(prisma.taskList.findMany).mockResolvedValue([{ id: LIST }] as never)
  vi.mocked(prisma.user.findUnique).mockResolvedValue(
    { id: viewer.id, name: viewer.name, email: viewer.email, image: null } as never)
  vi.mocked(prisma.user.findMany).mockImplementation((async ({ where, select, take }: FindMany) =>
    rows.filter(r => matches(r as never, where)).slice(0, take)
      // Only the selected columns come back, as from the database.
      .map(r => Object.fromEntries(Object.keys(select).map(key => [key, r[key as keyof Row]])))) as never)
  global.fetch = vi.fn(async (url: string) => GET(new NextRequest(new URL(url, 'http://localhost')))) as never
})

async function search(params: string) {
  const response = await GET(new NextRequest(`http://localhost/api/v1/users/search?${params}`))
  expect(response.status).toBe(200)
  return await response.json() as {
    users: Array<{ id: string; isAIAgent?: boolean; isListMember: boolean; isConnected?: boolean }>
    listMemberCount: number
  }
}

describe('ADEV-1468: the search route on a shared list', () => {
  for (const params of [`listIds=${LIST}`, `listIds=${LIST}&includeAIAgents=true`, `listIds=${LIST}&q=gemini`]) {
    it(`leaves out the Off agent (${params})`, async () => {
      const { users } = await search(params)
      expect(users.map(u => u.id)).not.toContain('gemini')
    })
  }

  it('returns each agent as an agent and each person as a person', async () => {
    const { users, listMemberCount } = await search(`listIds=${LIST}&includeAIAgents=true`)
    const ids = (agents: boolean) => users.filter(u => !!u.isAIAgent === agents).map(u => u.id).sort()
    expect(ids(true)).toEqual(['astrid', 'claude', 'copilot'])
    expect(ids(false)).toEqual(['olive', 'pat', 'vic'])
    expect(users.every(u => u.isListMember)).toBe(true)
    expect(listMemberCount).toBe(6)
    expect(users.find(u => u.id === 'copilot')?.isConnected).toBe(false)
    expect(users.find(u => u.id === 'claude')?.isConnected).toBe(true)
  })

  it('does not let agents use up the places for people', async () => {
    rows = [
      ...Array.from({ length: 12 }, (_, i) => ({ ...agentRow('gemini', 'Off Gemini'), id: `off-${i}` })),
      ...roster,
    ]
    const { users } = await search(`listIds=${LIST}&includeAIAgents=true`)
    expect(users.map(u => u.id)).toEqual(expect.arrayContaining(['olive', 'pat', 'vic']))
  })
})

function sheet(props: Partial<React.ComponentProps<typeof PriorityAssigneePicker>> = {}) {
  return render(
    <PriorityAssigneePicker
      isOpen onClose={vi.fn()} onSelect={vi.fn()} selectedPriority={0} selectedAssignee={null}
      availableUsers={[]} currentUser={viewer as unknown as User} layout="quickAdd" listIds={[LIST]} {...props}
    />,
  )
}

/** The disconnected agent keeps its "Connect to use" row (ADEV-414). */
function expectRoster() {
  expect(screen.getByText('Pat Person')).toBeInTheDocument()
  expect(screen.getByText('Olive Owner')).toBeInTheDocument()
  expect(screen.getByText('Connected Claude')).toBeInTheDocument()
  expect(screen.getByText('Disconnected Copilot')).toBeInTheDocument()
  expect(screen.getAllByRole('link')).toHaveLength(1)
  expect(screen.queryByText('Off Gemini')).not.toBeInTheDocument()
}

describe('ADEV-1468: the pickers on a list somebody else owns', () => {
  it('quick add', async () => {
    sheet()
    await screen.findByText('Pat Person')
    expectRoster()
  })

  it('quick add offers no agents from its own roster before the answer, or when there is none', async () => {
    global.fetch = vi.fn(async () => { throw new Error('offline') }) as never
    sheet({ availableUsers: roster as unknown as User[] })
    await waitFor(() => expect(global.fetch).toHaveBeenCalled())
    expect(screen.getByText('Pat Person')).toBeInTheDocument()
    expect(screen.queryByText('Off Gemini')).not.toBeInTheDocument()
  })

  it('task details', async () => {
    render(<UserPicker onUserSelect={vi.fn()} listIds={[LIST]} includeAIAgents inline autoFocus debounceMs={0} />)
    await screen.findByText('Pat Person')
    expectRoster()
  })

  it('the default assignee in list settings', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    const list = {
      id: LIST, name: 'Shared', color: '#3b82f6', ownerId: 'olive', owner: roster[0], privacy: 'SHARED',
      listMembers: roster.slice(1).map(user => ({ userId: user.id, role: 'admin', user })),
    } as unknown as TaskList
    render(<DefaultTaskSettingsSection list={list} canEditSettings onUpdate={vi.fn()} />)
    fireEvent.click(screen.getByText('Task Creator'))
    await waitFor(() => expect(global.fetch).toHaveBeenCalled())
    fireEvent.keyDown(screen.getAllByRole('combobox')[0], { key: 'Enter' })
    expect(await screen.findByRole('option', { name: /Connected Claude/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Pat Person/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Off Gemini/ })).not.toBeInTheDocument()
  })
})
