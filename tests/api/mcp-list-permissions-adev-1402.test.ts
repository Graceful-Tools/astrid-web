/**
 * Regression for ADEV-1402.
 *
 * The member and list handlers behind /api/mcp/operations said "admin required"
 * but their query also matched any member, so a plain member could add people
 * (as admins too), change roles, remove people and rewrite the list's settings.
 * The v1 routes refuse all of it.
 *
 * `findFirst` below answers from the `where` it is given, so a handler that
 * decides in its query and one that decides from the loaded roster are both
 * judged on what they let through.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { customAgentEmail } from '@/lib/brand/agent-emails'

const service = vi.hoisted(() => ({
  addListMember: vi.fn(),
  changeListMemberRole: vi.fn(async () => true),
  removeListMember: vi.fn(),
}))
const db = vi.hoisted(() => ({
  taskList: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
  listMember: { findFirst: vi.fn(), count: vi.fn() },
  listInvite: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
  invitation: { create: vi.fn(), updateMany: vi.fn(async () => ({ count: 0 })) },
  user: { findUnique: vi.fn() },
  project: { findMany: vi.fn(async () => []) },
  task: { findMany: vi.fn(async () => []) },
  // The save runs in a transaction, on this same client (ADEV-1469).
  async $transaction(run: (tx: unknown) => unknown) { return run(this) },
}))
const broadcastListEvent = vi.hoisted(() => vi.fn(async (_event: { type: string; recipients: string[] }) => {}))
const toggleFavorite = vi.hoisted(() => vi.fn())
const saveListViewPreferences = vi.hoisted(() => vi.fn())

vi.mock('@/lib/prisma', () => ({ prisma: db }))
vi.mock('@/services/list-member.service', () => service)
vi.mock('@/lib/public-lists-cache', () => ({ invalidatePublicListsCache: vi.fn() }))
vi.mock('@/lib/lists/v1-list-shape', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastListEvent,
}))
vi.mock('@/lib/favorites', () => ({
  toggleFavorite,
  hydrateListFavorites: vi.fn(),
  hydrateSingleListFavorite: vi.fn(),
}))
vi.mock('@/lib/list-view-preferences', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  saveListViewPreferences,
  hydrateSingleListViewPreferences: vi.fn(),
}))

const { addListMember, updateListMember, removeListMember } = await import(
  '@/app/api/mcp/operations/handlers/member-operations'
)
const { updateList } = await import('@/app/api/mcp/operations/handlers/list-operations')

const LIST = 'list-1'
const person = (id: string) => ({
  id, name: id, email: `${id}@example.com`, image: null,
  isAIAgent: false, aiAgentType: null, aiAgentConfig: null, emailVerified: new Date(0),
})
const customAgent = (id: string, registeredBy: string) => ({
  ...person(id), email: customAgentEmail(id), isAIAgent: true, aiAgentType: 'openclaw_worker',
  aiAgentConfig: JSON.stringify({ registeredBy }),
})
const USERS = [
  ...['owner', 'admin', 'member', 'viewer', 'other', 'stranger', 'project-admin', 'newcomer'].map(person),
  customAgent('members-agent', 'member'),
  customAgent('viewers-agent', 'viewer'),
  customAgent('others-agent', 'other'),
]

const list = {
  id: LIST,
  name: 'Team',
  ownerId: 'owner',
  owner: person('owner'),
  privacy: 'PRIVATE',
  isVirtual: false,
  projectId: 'project-1',
  project: {
    id: 'project-1',
    ownerId: 'owner',
    members: [{ userId: 'project-admin', role: 'admin' }],
    lists: [],
  },
  listMembers: [
    { userId: 'admin', role: 'admin' },
    { userId: 'member', role: 'member' },
    { userId: 'viewer', role: 'viewer' },
    { userId: 'other', role: 'member' },
  ],
}

type Clause = { ownerId?: string; listMembers?: { some: { userId: string; role?: string } } }
function matches(where: { id?: string; OR?: Clause[] }) {
  if (where.id !== LIST) return false
  return !where.OR || where.OR.some(clause => {
    if (clause.ownerId) return clause.ownerId === list.ownerId
    const seat = clause.listMembers?.some
    return !!seat && list.listMembers.some(
      m => m.userId === seat.userId && (!seat.role || m.role === seat.role),
    )
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  db.taskList.findFirst.mockImplementation(async ({ where }) => (matches(where) ? list : null))
  db.taskList.findUnique.mockImplementation(async ({ where }) => (matches(where) ? list : null))
  db.taskList.findMany.mockImplementation(async ({ where }) => (where.id.in.includes(LIST) ? [list] : []))
  db.taskList.update.mockResolvedValue({
    ...list, listMembers: list.listMembers.map(m => ({ ...m, user: person(m.userId) })), _count: { tasks: 0 },
  })
  db.listMember.findFirst.mockImplementation(async ({ where }) =>
    list.listMembers.find(m => m.userId === where.userId) ?? null)
  db.listMember.count.mockResolvedValue(1)
  db.listInvite.findFirst.mockResolvedValue(null)
  db.listInvite.deleteMany.mockResolvedValue({ count: 1 })
  db.user.findUnique.mockImplementation(async ({ where }) =>
    USERS.find(u => u.id === where.id || u.email === where.email) ?? null)
})

const REFUSED = /insufficient permissions/
const add = (as: string, who: string, role = 'member') =>
  addListMember('', LIST, USERS.find(u => u.id === who)?.email ?? `${who}@example.com`, role, as)

const MANAGERS = ['owner', 'admin']
const OTHERS = ['member', 'viewer', 'stranger']

describe('ADEV-1402: MCP add_list_member', () => {
  it.each([...MANAGERS, 'project-admin'])('%s may add a person', async as => {
    await expect(add(as, 'newcomer', 'admin')).resolves.toMatchObject({ success: true })
    expect(service.addListMember).toHaveBeenCalledOnce()
  })

  it.each(OTHERS)('%s may not add a person', async as => {
    await expect(add(as, 'newcomer')).rejects.toThrow(REFUSED)
    expect(service.addListMember).not.toHaveBeenCalled()
  })

  it.each(OTHERS)('%s may not invite an address with no account', async as => {
    await expect(add(as, 'nobody-yet', 'admin')).rejects.toThrow(REFUSED)
    expect(db.invitation.create).not.toHaveBeenCalled()
  })

  it('a member may add their own agent', async () => {
    await expect(add('member', 'members-agent')).resolves.toMatchObject({ success: true })
    expect(service.addListMember).toHaveBeenCalledWith(expect.objectContaining({ role: 'member' }))
  })

  it.each([
    ['member', 'members-agent', 'admin'],
    ['member', 'others-agent', 'member'],
    ['viewer', 'viewers-agent', 'member'],
  ])('%s may not add %s as %s', async (as, agent, role) => {
    await expect(add(as, agent, role)).rejects.toThrow(REFUSED)
    expect(service.addListMember).not.toHaveBeenCalled()
  })
})

describe('ADEV-1378: a personal agent through MCP', () => {
  it.each(MANAGERS)('%s may not add somebody else\'s', async as => {
    await expect(add(as, 'members-agent')).rejects.toThrow()
    expect(service.addListMember).not.toHaveBeenCalled()
  })

  it('a member may take their own off, and nobody else\'s', async () => {
    db.listMember.findFirst.mockImplementation(async ({ where }) => ({ userId: where.userId, role: 'member' }))
    await expect(removeListMember('', LIST, 'others-agent', undefined, false, 'member')).rejects.toThrow(REFUSED)
    await expect(removeListMember('', LIST, 'members-agent', undefined, false, 'member')).resolves.toMatchObject({ success: true })
    expect(service.removeListMember).toHaveBeenCalledOnce()
  })
})

describe('ADEV-1402: MCP update_list_member', () => {
  it.each(MANAGERS)('%s may change a role', async as => {
    await expect(updateListMember('', LIST, 'other', 'admin', as)).resolves.toMatchObject({ success: true })
  })

  it.each(OTHERS)('%s may not make themselves an admin', async as => {
    await expect(updateListMember('', LIST, as, 'admin', as)).rejects.toThrow(REFUSED)
    expect(service.changeListMemberRole).not.toHaveBeenCalled()
  })
})

describe('ADEV-1402: MCP remove_list_member', () => {
  it.each(MANAGERS)('%s may remove someone else', async as => {
    await expect(removeListMember('', LIST, 'other', undefined, false, as)).resolves.toMatchObject({ success: true })
  })

  it.each(OTHERS)('%s may not remove someone else', async as => {
    await expect(removeListMember('', LIST, 'other', undefined, false, as)).rejects.toThrow(REFUSED)
    expect(service.removeListMember).not.toHaveBeenCalled()
  })

  it('a member may remove themselves', async () => {
    await expect(removeListMember('', LIST, 'member', undefined, false, 'member')).resolves.toMatchObject({ success: true })
  })

  it('a member may not cancel an invitation, even naming themselves', async () => {
    await expect(removeListMember('', LIST, 'member', 'x@example.com', true, 'member')).rejects.toThrow(REFUSED)
    expect(db.listInvite.deleteMany).not.toHaveBeenCalled()
  })
})

describe('ADEV-1402: MCP update_list', () => {
  it.each(MANAGERS)('%s may change settings', async as => {
    await updateList('', LIST, { name: 'New', privacy: 'PUBLIC' }, as)
    expect(db.taskList.update.mock.calls[0][0].data).toEqual({ name: 'New', privacy: 'PUBLIC' })
    // Everyone else on the list hears it once, as after PUT /api/v1/lists/:id (ADEV-1469).
    expect(broadcastListEvent).toHaveBeenCalledOnce()
    const [event] = broadcastListEvent.mock.calls[0]
    expect(event.type).toBe('list_updated')
    // The project's people are on the list too (ADEV-1580).
    expect([...event.recipients].sort())
      .toEqual(['admin', 'member', 'other', 'owner', 'project-admin', 'viewer'].filter(id => id !== as))
  })

  it('answers with a person\'s id, name and email only (ADEV-1469)', async () => {
    const full = { ...person('owner'), image: 'https://example.test/o.png' }
    db.taskList.update.mockResolvedValue({
      ...list, owner: full, listMembers: [{ userId: 'admin', role: 'admin', user: person('admin') }], _count: { tasks: 0 },
    })
    const { list: answer } = await updateList('', LIST, { name: 'New' }, 'owner')
    expect(answer.owner).toEqual({ id: 'owner', name: 'owner', email: 'owner@example.com' })
    expect(answer.listMembers[0].user).toEqual({ id: 'admin', name: 'admin', email: 'admin@example.com' })
  })

  it.each(OTHERS)('%s may not change settings', async as => {
    for (const change of [{ name: 'New' }, { privacy: 'PUBLIC' }, { defaultPriority: 3 }]) {
      await expect(updateList('', LIST, change, as)).rejects.toThrow(REFUSED)
    }
    expect(db.taskList.update).not.toHaveBeenCalled()
  })

  it('a member may set their own favorite, sort and filters', async () => {
    await updateList('', LIST, { isFavorite: true, sortBy: 'priority', filterPriority: '3' }, 'member')
    expect(toggleFavorite).toHaveBeenCalledWith('member', LIST, true)
    expect(saveListViewPreferences).toHaveBeenCalledWith({
      userId: 'member', listId: LIST, preferences: { sortBy: 'priority', filterPriority: '3' },
    })
    expect(db.taskList.update.mock.calls[0][0].data).toEqual({})
  })

  it('refuses the whole update when a member mixes in a setting', async () => {
    await expect(updateList('', LIST, { isFavorite: true, name: 'New' }, 'member')).rejects.toThrow(REFUSED)
    expect(toggleFavorite).not.toHaveBeenCalled()
  })
})
