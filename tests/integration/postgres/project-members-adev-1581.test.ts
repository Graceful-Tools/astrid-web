/**
 * ADEV-1581: sections B to F of the access matrix in docs/specs/PROJECT_MEMBERSHIP.md, and the roster
 * row of G. Each name starts with its row. Real rows and the real routes; the signed-in person, the
 * flags, the mail transport and the live stream's last step are replaced.
 */
import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentEmail, customAgentEmail } from '@/lib/brand/agent-emails'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix,connectAppPrisma, runPrefix } from './support/db'
import {
  createPeople, createProject, dispatch, request, TRANSPORTS, VIA, type Name, type Person, type World,
} from './support/project-people'

const caller = vi.hoisted(() => ({ userId: '', email: '', scopes: ['*'] }))
const flags = vi.hoisted(() => new Set<string>())
const sent = vi.hoisted(() => [] as Array<{ to: string[]; type: string; data: Record<string, any> }>)
const mails = vi.hoisted(() => [] as Array<Record<string, string>>)

vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: caller.userId, source: 'oauth', scopes: caller.scopes, isAIAgent: false,
    user: { id: caller.userId, email: caller.email, name: null, isAIAgent: false },
  })),
}))
vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => ({ user: { id: caller.userId, email: caller.email, name: null } })),
}))
vi.mock('@/lib/feature-flags', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/feature-flags')>()),
  isFeatureEnabled: vi.fn(async (key: string) => flags.has(key)),
}))
vi.mock('@/lib/email', () => ({
  sendListInvitationEmail: vi.fn(async (mail: Record<string, string>) => { mails.push(mail) }),
  sendProjectInvitationEmail: vi.fn(async (mail: Record<string, string>) => { mails.push(mail) }),
}))
vi.mock('@/lib/sse-utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/sse-utils')>()),
  broadcastToUsers: vi.fn(async (to: string[], event: { type: string; data: Record<string, any> }) => {
    sent.push({ to: [...to], type: event.type, data: event.data })
  }),
}))

let prisma: PrismaClient
let world: World
let people: World['people']
const prefix = runPrefix('projmembers').toLowerCase()
const id = (name: Name) => people[name].id

function as(name: Name | Person) {
  const person = typeof name === 'string' ? people[name] : name
  caller.userId = person.id
  caller.email = person.email
}
const projectRole = async (who: Name | Person) =>
  (await prisma.projectMember.findUnique({
    where: { projectId_userId: { projectId: world.projectId, userId: typeof who === 'string' ? id(who) : who.id } },
  }))?.role ?? null
const seat = async (listId: string, name: Name) =>
  (await prisma.listMember.findUnique({ where: { listId_userId: { listId, userId: id(name) } } }))?.role ?? null
/** Can they open the list now? */
const opens = async (who: Name | Person, listId: string) => {
  as(who)
  return (await request('GET', `/api/v1/lists/${listId}`)).ok
}
const SINCE = '2026-01-01T00:00:00.000Z'
/** What a device that was offline learns from its next sync. */
const sync = async (who: Name | Person, since = SINCE) => {
  as(who)
  const { body } = await request('GET', `/api/v1/lists?updatedSince=${encodeURIComponent(since)}`)
  return { lists: (body.lists as Array<{ id: string }>).map(list => list.id), gone: (body.deletedIds ?? []) as string[] }
}
const heardBy = (name: Name) => sent.filter(({ to }) => to.includes(id(name)))

beforeAll(async () => {
  vi.stubEnv('NEXTAUTH_URL', 'http://localhost:3000')
  vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
    dispatch(url.replace('http://localhost', ''), { method: init.method, body: init.body as string }))
  prisma = await connectAppPrisma()
  people = await createPeople(prisma, prefix)
}, 60_000)

beforeEach(async () => {
  caller.scopes = ['*']
  flags.clear()
  flags.add('project_mode').add('project_members')
  await prisma.invitation.deleteMany({ where: { senderId: { in: Object.values(people).map(person => person.id) } } })
  world = await createProject(prisma, people, `${prefix} Launch`)
  sent.length = 0
  mails.length = 0
})

afterAll(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  if (!prisma) return
  await prisma.user.deleteMany({ where: { id: people?.AG?.id ?? '' } })
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe.each(VIA)('B. managing project people, through %s', via => {
  const api = TRANSPORTS[via]
  const STRANGER = 'PROJECT_NOT_FOUND'
  const FORBIDDEN = 'PROJECT_MEMBERS_FORBIDDEN'

  it.each([
    ['PO', undefined, undefined], ['PA', undefined, undefined], ['PM', undefined, FORBIDDEN],
    ['LO', STRANGER, STRANGER], ['LA', STRANGER, STRANGER], ['LM', STRANGER, STRANGER], ['X', STRANGER, STRANGER],
  ] as const)('B1 %s: see, add, change role and remove', async (who, seeing, managing) => {
    as(who)
    const see = await api.see(world.projectId)
    expect(see.code).toBe(seeing)
    if (see.ok) {
      expect(see.body.members.map((m: any) => [m.user.id, m.role])).toEqual([
        [id('PO'), 'owner'], [id('PA'), 'admin'], [id('PM'), 'member'], [id('PMLA'), 'member'],
      ])
      expect(see.body.canManage).toBe(managing === undefined)
      expect('invitations' in see.body).toBe(managing === undefined)
    }
    expect((await api.add(world.projectId, { email: people.X.email }, 'admin')).code).toBe(managing)
    expect(await projectRole('X')).toBe(managing ? null : 'admin')
    expect((await api.setRole(world.projectId, id('PMLA'), 'admin')).code).toBe(managing)
    expect(await projectRole('PMLA')).toBe(managing ? 'member' : 'admin')
    expect((await api.remove(world.projectId, id('PMLA'))).code).toBe(managing)
    expect(await projectRole('PMLA')).toBe(managing ? 'member' : null)
  })

  it('B1 a project that does not exist answers a stranger the same way', async () => {
    as('X')
    const real = await api.see(world.projectId)
    const none = await api.see('no-such-project')
    expect({ ...real }).toEqual({ ...none })
  })

  it('B2 the admin promotes a member, then sets them back', async () => {
    as('PA')
    expect((await api.setRole(world.projectId, id('PM'), 'admin')).ok).toBe(true)
    expect(await projectRole('PM')).toBe('admin')
    expect((await api.setRole(world.projectId, id('PM'), 'member')).ok).toBe(true)
    expect(await projectRole('PM')).toBe('member')
  })

  it('B3 nobody changes or removes the owner', async () => {
    for (const who of ['PO', 'PA', 'PM'] as const) {
      as(who)
      expect((await api.setRole(world.projectId, id('PO'), 'member')).code).toBe('PROJECT_OWNER_FIXED')
      expect((await api.remove(world.projectId, id('PO'))).code).toBe('PROJECT_OWNER_FIXED')
    }
    expect(await projectRole('PO')).toBe('admin')
  })

  it('B5 adding somebody twice, or at the same moment, is one row and no error', async () => {
    as('PO')
    const both = await Promise.all([1, 2, 3].map(() => api.add(world.projectId, { email: people.X.email }, 'member')))
    expect(both.map(answer => answer.ok)).toEqual([true, true, true])
    // Adding again never changes a role.
    expect((await api.add(world.projectId, { email: people.X.email }, 'admin')).body.member.role).toBe('member')
    expect(await prisma.projectMember.count({ where: { projectId: world.projectId, userId: id('X') } })).toBe(1)
  })

  const has = async (email: string) =>
    (await prisma.projectMember.count({ where: { projectId: world.projectId, user: { email } } })) === 1

  // AG is PM's own. Claude is shared, and has an account only once somebody uses it here.
  it.each([
    ['PO', undefined, 'AGENT_NOT_YOURS'], ['PA', undefined, 'AGENT_NOT_YOURS'], ['PM', FORBIDDEN, undefined],
    ['PMLA', FORBIDDEN, 'AGENT_NOT_YOURS'], ['LO', STRANGER, STRANGER], ['LM', STRANGER, STRANGER], ['X', STRANGER, STRANGER],
  ] as const)('B6 %s adds the shared agent, and PM\'s (ADEV-1683)', async (who, sharing, adding) => {
    as(who)
    for (const [email, refused] of [[agentEmail('claude'), sharing], [people.AG.email, adding]] as const) {
      // Nobody makes one an admin.
      const asAdmin = await api.add(world.projectId, { email }, 'admin')
      expect(asAdmin.ok).toBe(false)
      if (!refused) expect(asAdmin.code).toBe('AGENTS_ARE_MEMBERS')
      const added = await api.add(world.projectId, { email })
      expect(added.code).toBe(refused)
      expect(await has(email)).toBe(!refused)
      if (added.ok) expect(added.body.member).toMatchObject({ role: 'member', user: { email, isAIAgent: true } })
    }
    // An agent is never sent an invitation.
    expect(mails).toEqual([])
  })

  it.each([
    ['PO', undefined, undefined], ['PA', undefined, undefined], ['PM', FORBIDDEN, undefined],
    ['PMLA', FORBIDDEN, FORBIDDEN], ['LO', STRANGER, STRANGER], ['X', STRANGER, STRANGER],
  ] as const)('B6 %s removes the shared agent, and PM\'s (ADEV-1683)', async (who, sharing, removing) => {
    as('PO')
    const shared = (await api.add(world.projectId, { email: agentEmail('claude') })).body.member.user.id as string
    as('PM')
    expect((await api.add(world.projectId, { email: people.AG.email })).ok).toBe(true)
    as(who)
    expect((await api.setRole(world.projectId, id('AG'), 'admin')).ok).toBe(false)
    expect((await api.remove(world.projectId, shared)).code).toBe(sharing)
    expect((await api.remove(world.projectId, id('AG'))).code).toBe(removing)
    expect([await has(agentEmail('claude')), await has(people.AG.email)]).toEqual([!!sharing, !!removing])
  })

  it('B6 somebody else\'s agent and an address nobody has are refused alike, and by id too', async () => {
    as('PO')
    const real = await api.add(world.projectId, { email: people.AG.email })
    const none = await api.add(world.projectId, { email: customAgentEmail(`nobody-${prefix}`) })
    expect(real.code).toBe('AGENT_NOT_YOURS')
    expect({ ...none }).toEqual({ ...real })
    expect((await api.add(world.projectId, { userId: id('AG') })).code).toBe('AGENT_NOT_YOURS')
    as('PM')
    expect((await api.add(world.projectId, { userId: id('AG') })).ok).toBe(true)
    as('PO')
    expect((await api.setRole(world.projectId, id('AG'), 'admin')).code).toBe('AGENTS_ARE_MEMBERS')
  })

  it('B6 an agent nobody can say the owner of is refused to everybody', async () => {
    await prisma.user.update({ where: { id: id('AG') }, data: { agentOwnerId: null, aiAgentConfig: null } })
    try {
      for (const who of ['PO', 'PM'] as const) {
        as(who)
        expect((await api.add(world.projectId, { email: people.AG.email })).code).toBe('AGENT_NOT_YOURS')
      }
    } finally {
      await prisma.user.update({
        where: { id: id('AG') }, data: { agentOwnerId: id('PM'), aiAgentConfig: JSON.stringify({ registeredBy: id('PM') }) },
      })
    }
  })

  it('B7 a goals-only project and a GitHub-backed board take nobody', async () => {
    as('PO')
    await prisma.project.update({ where: { id: world.projectId }, data: { goalsOnly: true } })
    expect((await api.add(world.projectId, { email: people.X.email })).code).toBe('PROJECT_IS_GOALS_ONLY')
    expect((await api.add(world.projectId, { email: agentEmail('claude') })).code).toBe('PROJECT_IS_GOALS_ONLY')
    await prisma.project.update({ where: { id: world.projectId }, data: { goalsOnly: false } })
    await prisma.gitHubProjectBinding.create({
      data: { projectId: world.projectId, installationId: 1, projectNodeId: `${world.projectId}-node`, number: 1, statusOptionMap: {} },
    })
    expect((await api.add(world.projectId, { email: people.X.email })).code).toBe('PROJECT_MEMBERS_ON_GITHUB')
    expect((await api.add(world.projectId, { email: agentEmail('claude') })).code).toBe('PROJECT_MEMBERS_ON_GITHUB')
    expect(await projectRole('X')).toBeNull()
  })

  it('B8 a token that may only read cannot add', async () => {
    as('PO')
    caller.scopes = ['projects:read']
    expect((await api.see(world.projectId)).ok).toBe(true)
    expect((await api.add(world.projectId, { email: people.X.email })).ok).toBe(false)
    expect(await projectRole('X')).toBeNull()
  })

  it.each(['project_mode', 'project_members'])('B9 with %s off it is refused, and access stays', async flag => {
    flags.delete(flag)
    as('PO')
    expect((await api.see(world.projectId)).ok).toBe(false)
    expect((await api.add(world.projectId, { email: people.X.email })).ok).toBe(false)
    expect((await api.remove(world.projectId, id('PM'))).ok).toBe(false)
    expect('projectMembers' in (await api.roster(world.L1)).body).toBe(false)
    expect(await opens('PM', world.L1)).toBe(true)
  })

  it('B10 an admin demoted while their request is in flight is refused', async () => {
    as('PA')
    let adding: Promise<{ code?: string }> | undefined
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${world.projectId} FOR UPDATE`
      await tx.projectMember.updateMany({ where: { projectId: world.projectId, userId: id('PA') }, data: { role: 'member' } })
      adding = api.add(world.projectId, { email: people.X.email })
      await new Promise(resolve => setTimeout(resolve, 400))
    }, { timeout: 20_000 })
    expect((await adding)?.code).toBe('PROJECT_MEMBERS_FORBIDDEN')
    expect(await projectRole('X')).toBeNull()
  })

  it('adds by id only somebody whose address the adder may already see', async () => {
    as('PO')
    // LM sits on L1, which PO manages through the project.
    expect((await api.add(world.projectId, { userId: id('LM') })).ok).toBe(true)
    // Not X, who was in PO's projects in earlier rows: an id picked up from a public list must not
    // reveal who somebody is.
    const unknown = await prisma.user.create({ data: buildUserCreate({ email: `unknown-${world.projectId}@example.test` }) })
    const stranger = await api.add(world.projectId, { userId: unknown.id })
    expect(stranger.code).toBe('PERSON_NOT_FOUND')
    expect(JSON.stringify(stranger)).not.toContain(unknown.email)
    expect(await prisma.projectMember.count({ where: { userId: unknown.id } })).toBe(0)
  })

  it('refuses a role or a person it cannot read', async () => {
    as('PO')
    expect((await api.add(world.projectId, { email: people.X.email }, 'owner')).ok).toBe(false)
    expect((await api.add(world.projectId, { email: 'not an address' })).ok).toBe(false)
    expect((await api.setRole(world.projectId, id('PM'), 'viewer')).ok).toBe(false)
    expect((await api.setRole(world.projectId, id('X'), 'admin')).code).toBe('PROJECT_MEMBER_NOT_FOUND')
  })
})

describe('B1, B3 leaving', () => {
  const leave = () => request('POST', `/api/v1/projects/${world.projectId}/leave`)
  it.each([
    ['PO', 409, 'PROJECT_OWNER_FIXED'], ['PA', 200, undefined], ['PM', 200, undefined], ['LM', 404, 'PROJECT_NOT_FOUND'],
  ] as const)('%s', async (who, status, code) => {
    as(who)
    expect(await leave()).toMatchObject({ status, ...(code ? { code } : {}) })
  })
})

describe.each(VIA)('C. the roster, through %s', via => {
  const api = TRANSPORTS[via]
  const projectMembers = (answer: { body: any }) => answer.body.projectMembers as Array<{ user: Record<string, unknown>; projectRole: string; role: string }>

  it('R1 somebody with both is in the project group once, an admin here', async () => {
    as('PA')
    const rows = projectMembers(await api.roster(world.L1)).filter(row => row.user.id === id('PMLA'))
    expect(rows).toMatchObject([{ projectRole: 'member', role: 'admin' }])
  })

  it('R2 a guest sees names and photos of project people, and no address of theirs', async () => {
    as('LM')
    const answer = await api.roster(world.L1)
    const rows = projectMembers(answer)
    expect(rows.map(row => row.user.id).sort()).toEqual([id('PO'), id('PA'), id('PM'), id('PMLA')].sort())
    expect(rows.every(row => typeof row.user.name === 'string')).toBe(true)
    for (const who of ['PO', 'PA', 'PM'] as const) expect(JSON.stringify(answer.body)).not.toContain(people[who].email)
  })

  it('R2 somebody with a seat of their own shows their address as today, and people in the project see everyone\'s', async () => {
    as('LM')
    const guest = await api.roster(world.L1)
    expect(guest.body.members.find((m: any) => m.id === id('PMLA')).email).toBe(people.PMLA.email)
    expect(projectMembers(guest).find(row => row.user.id === id('PMLA'))?.user.email).toBe(people.PMLA.email)
    as('PM')
    expect(projectMembers(await api.roster(world.L1)).map(row => row.user.email)).toContain(people.PA.email)
  })

  it('R4 a stranger on a public list is told nobody', async () => {
    as('X')
    const answer = await api.roster(world.L3)
    expect(answer.body.members).toEqual([])
    expect(answer.body.projectMembers ?? []).toEqual([])
  })

  it('R7 `members` is what it was', async () => {
    as('LM')
    const now = (await api.roster(world.L1)).body.members
    flags.clear()
    expect(now).toEqual((await api.roster(world.L1)).body.members)
    expect(now.map((m: any) => m.id).sort()).toEqual([id('LO'), id('LA'), id('LM'), id('LV'), id('PMLA')].sort())
  })

  it('a list in no project has an empty project group', async () => {
    as('LO')
    expect(projectMembers(await api.roster(world.L9))).toEqual([])
  })
})

describe('the project a roster belongs to (ADEV-1582)', () => {
  const projectOn = async (listId: string) => (await request('GET', `/api/v1/lists/${listId}/members`)).body.project

  it('is named to everybody on the list, a guest who cannot open the project included', async () => {
    for (const who of ['PO', 'PM', 'LM'] as const) {
      as(who)
      expect(await projectOn(world.L1)).toEqual({ id: world.projectId, name: `${prefix} Launch`, kind: 'ordinary' })
    }
  })

  it('is not named to a stranger, for a list in no project, or without the flag', async () => {
    as('X')
    expect(await projectOn(world.L3)).toBeUndefined()
    as('LO')
    expect(await projectOn(world.L9)).toBeUndefined()
    flags.delete('project_members')
    expect(await projectOn(world.L1)).toBeUndefined()
  })
})

describe('C. the roster', () => {
  const setListRole = (name: Name, role: string) => request('PUT', `/api/v1/lists/${world.L1}/members/${id(name)}`, { role })

  it('R3 a guest never finds somebody who is only on a sibling list', async () => {
    await prisma.listMember.create({ data: { listId: world.L2, userId: id('X'), role: 'member' } })
    as('LM')
    expect(JSON.stringify((await request('GET', `/api/v1/lists/${world.L1}/members`)).body)).not.toContain(id('X'))
    for (const listIds of [world.L1, world.L2, `${world.L1},${world.L2}`]) {
      expect(JSON.stringify((await request('GET', `/api/v1/users/search?listIds=${listIds}`)).body)).not.toContain(id('X'))
    }
  })

  it('R5 nobody takes a project person off one list, and removing the seat of somebody with both keeps the list on their device', async () => {
    as('LA')
    expect(await request('DELETE', `/api/v1/lists/${world.L1}/members/${id('PM')}`)).toMatchObject({ status: 409, code: 'MEMBER_VIA_PROJECT' })
    sent.length = 0
    expect((await request('DELETE', `/api/v1/lists/${world.L1}/members/${id('PMLA')}`)).status).toBe(200)
    expect(await seat(world.L1, 'PMLA')).toBeNull()
    expect(heardBy('PMLA').map(event => event.type)).not.toContain('list_member_removed')
    expect((await sync('PMLA')).gone).not.toContain(world.L1)
    expect(await opens('PMLA', world.L1)).toBe(true)
  })

  it('R5 over the legacy MCP operation too', async () => {
    const { removeListMember, getListMembers } = await import('@/app/api/mcp/operations/handlers/member-operations')
    await expect(removeListMember('', world.L1, id('PM'), undefined, false, id('LA'))).rejects.toThrow(/MEMBER_VIA_PROJECT/)
    const roster = await getListMembers('', world.L1, id('LM')) as { projectMembers: Array<{ user: { id: string; email?: string | null } }> }
    expect(roster.projectMembers.find(row => row.user.id === id('PM'))?.user).not.toHaveProperty('email')
  })

  it('R6 a project member is made admin of one list, then a member again, and no seat is left', async () => {
    as('LA')
    expect((await setListRole('PM', 'admin')).status).toBe(200)
    expect(await seat(world.L1, 'PM')).toBe('admin')
    expect(await seat(world.L2, 'PM')).toBeNull()
    as('LA')
    expect(await setListRole('PM', 'member')).toMatchObject({ status: 200, body: { member: { role: 'member' } } })
    expect(await seat(world.L1, 'PM')).toBeNull()
    expect((await sync('PM')).gone).not.toContain(world.L1)
    expect(await opens('PM', world.L1)).toBe(true)
  })

  it('R6 setting back a member with no seat tells a guest admin no address', async () => {
    as('LA')
    const answer = await setListRole('PM', 'member')
    expect(answer.status).toBe(200)
    expect(JSON.stringify(answer.body)).not.toContain(people.PM.email)
    expect(await seat(world.L1, 'PM')).toBeNull()
  })

  it.each(['admin', 'member'])('R4 the list\'s owner, also in the project, is not given a seat by the older routes (%s)', async role => {
    await prisma.projectMember.create({ data: { projectId: world.projectId, userId: id('LO'), role: 'member' } })
    const { PATCH } = await import('@/app/api/lists/[id]/members/route')
    const { updateListMember } = await import('@/app/api/mcp/operations/handlers/member-operations')
    as('LA')
    const answer = await PATCH(
      new NextRequest(`http://localhost/api/lists/${world.L1}/members`, {
        method: 'PATCH', body: JSON.stringify({ memberId: id('LO'), role }), headers: { 'content-type': 'application/json' },
      }),
      { params: Promise.resolve({ id: world.L1 }) },
    )
    expect(answer.status).toBe(404)
    await expect(updateListMember('', world.L1, id('LO'), role, id('LA'))).rejects.toThrow('Member not found')
    expect(await seat(world.L1, 'LO')).toBeNull()
  })

  it('R8 a guest never reads pending project invitations', async () => {
    as('PO')
    await TRANSPORTS.v1.add(world.projectId, { email: `${prefix}-new@example.test` })
    as('LM')
    expect(JSON.stringify((await request('GET', `/api/v1/lists/${world.L1}/members`)).body)).not.toContain(`${prefix}-new@`)
    expect((await TRANSPORTS.v1.see(world.projectId)).status).toBe(404)
    as('PM')
    expect(JSON.stringify((await TRANSPORTS.v1.see(world.projectId)).body)).not.toContain(`${prefix}-new@`)
  })
})

describe.each(VIA)('D. losing access, through %s', via => {
  const api = TRANSPORTS[via]

  it('L1, L9 a removed member loses every list at once, online or not', async () => {
    expect(await opens('PM', world.L1)).toBe(true)
    expect(await opens('PM', world.L2)).toBe(true)
    sent.length = 0
    as('PA')
    expect((await api.remove(world.projectId, id('PM'))).body.stillOnLists).toEqual([])
    expect(await opens('PM', world.L1)).toBe(false)
    expect(await opens('PM', world.L2)).toBe(false)
    const { lists, gone } = await sync('PM')
    expect(lists).not.toContain(world.L1)
    expect(gone).toEqual(expect.arrayContaining([world.L1, world.L2, world.L3]))
    expect(heardBy('PM').filter(event => event.type === 'list_member_removed').map(event => event.data.listId))
      .toEqual(expect.arrayContaining([world.L1, world.L2, world.L3]))
    expect(heardBy('PM').map(event => event.type)).toContain('project_member_removed')
  })

  it('L2 a seat of their own stays, and is named', async () => {
    as('PA')
    expect((await api.remove(world.projectId, id('PMLA'))).body.stillOnLists).toEqual([{ id: world.L1, name: 'Design' }])
    expect(await opens('PMLA', world.L1)).toBe(true)
    expect(await opens('PMLA', world.L2)).toBe(false)
    expect((await sync('PMLA')).gone).not.toContain(world.L1)
  })

  it('L3 alsoFromLists takes the seats the remover may manage, and never a list they own', async () => {
    const own = (await prisma.taskList.create({
      data: { name: 'Mine', color: '#3b82f6', ownerId: id('PMLA'), projectId: world.projectId },
    })).id
    as('PA')
    expect((await api.remove(world.projectId, id('PMLA'), true)).body.stillOnLists).toEqual([{ id: own, name: 'Mine' }])
    expect(await seat(world.L1, 'PMLA')).toBeNull()
    expect(await opens('PMLA', world.L1)).toBe(false)
    expect(await opens('PMLA', own)).toBe(true)
    expect((await sync('PMLA')).gone).toContain(world.L1)
  })

  it('L5, L6 their agent leaves the lists they lost, and stays where they still are', async () => {
    await prisma.listMember.createMany({ data: [world.L1, world.L2].map(listId => ({ listId, userId: id('AG'), role: 'member' })) })
    await prisma.listMember.create({ data: { listId: world.L1, userId: id('PM'), role: 'member' } })
    as('PA')
    await api.remove(world.projectId, id('PM'))
    expect(await seat(world.L1, 'AG')).toBe('member')
    expect(await seat(world.L2, 'AG')).toBeNull()
  })

  it('L7 a task they made stays theirs to open, and nothing else does', async () => {
    const task = (title: string, creator: Name) => prisma.task.create({
      data: { title: `${prefix} ${title}`, creatorId: id(creator), lists: { connect: { id: world.L1 } } },
    })
    const [mine, other] = [await task('mine', 'PM'), await task('other', 'LO')]
    as('PA')
    await api.remove(world.projectId, id('PM'))
    as('PM')
    const { GET } = await import('@/app/api/v1/tasks/[id]/route')
    const { NextRequest } = await import('next/server')
    const open = async (taskId: string) =>
      (await GET(new NextRequest('http://localhost/x'), { params: Promise.resolve({ id: taskId }) } as never)).status
    expect(await open(mine.id)).toBe(200)
    expect(await open(other.id)).not.toBe(200)
  })

  it('a removed person\'s pending invitation cannot let them back in', async () => {
    await prisma.invitation.create({
      data: {
        email: people.PM.email, token: `${prefix}-${via}-old`, type: 'PROJECT_SHARING', role: 'admin',
        projectId: world.projectId, senderId: id('PO'), expiresAt: new Date(Date.now() + 60_000),
      },
    })
    as('PA')
    await api.remove(world.projectId, id('PM'))
    as('PM')
    expect((await request('POST', `/api/invitations/${prefix}-${via}-old`)).ok).toBe(false)
    expect(await projectRole('PM')).toBeNull()
  })
})

describe('D. losing access', () => {
  it('L8 leaving names the lists they keep; leaving one list of the project is refused', async () => {
    as('PM')
    expect(await request('POST', `/api/v1/lists/${world.L1}/leave`)).toMatchObject({ status: 409, code: 'MEMBER_VIA_PROJECT' })
    expect((await request('POST', `/api/v1/projects/${world.projectId}/leave`)).body.stillOnLists).toEqual([])
    expect(await opens('PM', world.L1)).toBe(false)
    expect((await sync('PM')).gone).toContain(world.L2)
    as('PMLA')
    expect((await request('POST', `/api/v1/projects/${world.projectId}/leave`)).body.stillOnLists).toEqual([{ id: world.L1, name: 'Design' }])
  })

  it('L10 deleting the project ends access there only through it, and tells their devices', async () => {
    as('PO')
    expect((await request('DELETE', `/api/v1/projects/${world.projectId}`)).status).toBe(200)
    expect(await opens('PM', world.L1)).toBe(false)
    expect(await opens('PMLA', world.L1)).toBe(true)
    expect(await opens('LM', world.L1)).toBe(true)
    expect((await sync('PM')).gone).toEqual(expect.arrayContaining([world.L1, world.L2]))
    expect((await sync('PMLA')).gone).not.toContain(world.L1)
    expect(heardBy('PM').filter(event => event.type === 'list_member_removed').map(event => event.data.listId))
      .toEqual(expect.arrayContaining([world.L1, world.L2]))
  })
})

describe('E. moving lists', () => {
  const move = (listId: string, projectId: string | null) => request('PUT', `/api/v1/lists/${listId}`, { projectId })

  it('M1 a list moved in reaches the project\'s people, online or not', async () => {
    const mine = (await prisma.taskList.create({ data: { name: 'New', color: '#3b82f6', ownerId: id('PO') } })).id
    const before = new Date(Date.now() - 1000).toISOString()
    expect(await opens('PM', mine)).toBe(false)
    as('PO')
    sent.length = 0
    expect((await move(mine, world.projectId)).status).toBe(200)
    expect(await opens('PM', mine)).toBe(true)
    expect((await sync('PM', before)).lists).toContain(mine)
    expect(heardBy('PM').map(event => [event.type, event.data.listId])).toContainEqual(['list_member_added', mine])
  })

  it('M2 a list moved out is gone for its project\'s people, and stays for its own', async () => {
    as('LO')
    expect((await move(world.L1, null)).status).toBe(200)
    expect(await opens('PM', world.L1)).toBe(false)
    expect(await opens('LM', world.L1)).toBe(true)
    expect((await sync('PM')).gone).toContain(world.L1)
    expect((await sync('LM')).gone).not.toContain(world.L1)
    expect(heardBy('PM').map(event => [event.type, event.data.listId])).toContainEqual(['list_member_removed', world.L1])
    expect(heardBy('LM').map(event => event.type)).not.toContain('list_member_removed')
  })

  it('M3 from one project to another, in one step', async () => {
    const other = await prisma.project.create({
      data: {
        name: `${prefix} Other`, color: '#3b82f6', ownerId: id('PO'),
        members: { create: [{ userId: id('X'), role: 'member' }, { userId: id('PMLA'), role: 'member' }] },
      },
    })
    as('PO')
    expect((await move(world.L2, other.id)).status).toBe(200)
    expect(await opens('PM', world.L2)).toBe(false)
    expect(await opens('X', world.L2)).toBe(true)
    expect((await sync('PM')).gone).toContain(world.L2)
    // In both projects, so they never lost it.
    expect((await sync('PMLA')).gone).not.toContain(world.L2)
  })

  it.each([
    ['M4', 'LO', 200, undefined], ['M5', 'LA', 403, 'PROJECT_DETACH_FORBIDDEN'], ['M6', 'PA', 403, undefined],
  ] as const)('%s %s takes L1 out', async (_row, who, status, code) => {
    as(who)
    const answer = await move(world.L1, null)
    if (status === 200) expect(answer.status).toBe(200)
    else expect(answer.ok).toBe(false)
    if (code) expect(answer.code).toBe(code)
    expect((await prisma.taskList.findUniqueOrThrow({ where: { id: world.L1 } })).projectId).toBe(status === 200 ? null : world.projectId)
  })

  it('M4 taking a list out is not leave to put it into another project', async () => {
    const other = await prisma.project.create({ data: { name: `${prefix} Third`, color: '#3b82f6', ownerId: id('X') } })
    as('LO')
    expect(await move(world.L1, other.id)).toMatchObject({ status: 403, code: 'PROJECT_ATTACH_FORBIDDEN' })
  })

  it('M7 a project member may not move their own list in', async () => {
    const mine = (await prisma.taskList.create({ data: { name: 'Mine', color: '#3b82f6', ownerId: id('PM') } })).id
    as('PM')
    expect(await move(mine, world.projectId)).toMatchObject({ status: 403, code: 'PROJECT_ATTACH_FORBIDDEN' })
  })
})

describe('F. invitations', () => {
  let invitee: Person
  let count = 0
  /** Invite an address with no account, then open the account: what a new person does. */
  async function invite(via: (typeof VIA)[number], role = 'member', inviter: Name = 'PO') {
    const email = `${prefix}-invitee${count += 1}@example.test`
    as(inviter)
    const answer = await TRANSPORTS[via].add(world.projectId, { email }, role)
    expect(answer.ok).toBe(true)
    expect(answer.body.member).toBeUndefined()
    expect(answer.body.invitation).toMatchObject({ email, role })
    expect(JSON.stringify(answer.body)).not.toContain('"token"')
    expect(mails).toHaveLength(1)
    expect(mails[0]).toMatchObject({ to: email, projectName: `${prefix} Launch` })
    invitee = await prisma.user.create({ data: { email, name: 'Newcomer' }, select: { id: true, email: true } })
    return { id: answer.body.invitation.id as string, token: new URL(mails[0].invitationUrl).pathname.split('/').pop()! }
  }
  const accept = (token: string) => request('POST', `/api/invitations/${token}`)

  it.each(VIA)('I1 accepting joins with the invited role, and every list appears, through %s', async via => {
    const before = new Date(Date.now() - 1000).toISOString()
    const { token } = await invite(via, 'admin')
    as(invitee)
    expect((await request('GET', `/api/invitations/${token}`)).body.invitation).toMatchObject({ type: 'PROJECT_SHARING', projectName: `${prefix} Launch` })
    sent.length = 0
    expect((await accept(token)).ok).toBe(true)
    expect(await projectRole(invitee)).toBe('admin')
    expect(await opens(invitee, world.L1)).toBe(true)
    expect(await opens(invitee, world.L2)).toBe(true)
    expect(await opens(invitee, world.L9)).toBe(false)
    expect((await sync(invitee, before)).lists).toEqual(expect.arrayContaining([world.L1, world.L2, world.L3]))
    expect(heardBy('PA').map(event => event.type)).toContain('project_member_added')
  })

  it('I2 signed in as somebody else', async () => {
    const { token } = await invite('v1')
    as('X')
    expect((await accept(token)).status).toBe(403)
    expect(await projectRole('X')).toBeNull()
  })

  it('I3 used twice, expired or cancelled', async () => {
    const used = await invite('v1')
    as(invitee)
    expect((await accept(used.token)).ok).toBe(true)
    expect((await accept(used.token)).status).toBe(410)
    mails.length = 0
    const expired = await invite('v1')
    await prisma.invitation.update({ where: { id: expired.id }, data: { expiresAt: new Date(Date.now() - 1000) } })
    as(invitee)
    expect((await accept(expired.token)).status).toBe(410)
    mails.length = 0
    const cancelled = await invite('v1')
    as('PA')
    expect((await request('DELETE', `/api/v1/projects/${world.projectId}/invitations/${cancelled.id}`)).status).toBe(200)
    as(invitee)
    expect((await accept(cancelled.token)).ok).toBe(false)
    expect(await projectRole(invitee)).toBeNull()
  })

  it('I4 the project is gone, or the inviter may no longer invite', async () => {
    const byAdmin = await invite('v1', 'member', 'PA')
    await prisma.projectMember.updateMany({ where: { projectId: world.projectId, userId: id('PA') }, data: { role: 'member' } })
    as(invitee)
    expect((await accept(byAdmin.token)).ok).toBe(false)
    expect(await projectRole(invitee)).toBeNull()
    mails.length = 0
    const orphan = await invite('v1')
    await prisma.taskList.updateMany({ where: { projectId: world.projectId }, data: { projectId: null } })
    await prisma.project.delete({ where: { id: world.projectId } })
    as(invitee)
    expect((await accept(orphan.token)).ok).toBe(false)
  })

  it('I5 the role changed before it is accepted, by somebody who may', async () => {
    const pending = await invite('v1', 'member')
    const patch = () => request('PATCH', `/api/v1/projects/${world.projectId}/invitations/${pending.id}`, { role: 'admin' })
    as('PM')
    expect(await patch()).toMatchObject({ status: 403, code: 'PROJECT_MEMBERS_FORBIDDEN' })
    as('LM')
    expect((await patch()).status).toBe(404)
    as('PA')
    expect((await patch()).body.invitation).toMatchObject({ role: 'admin' })
    as(invitee)
    expect((await accept(pending.token)).ok).toBe(true)
    expect(await projectRole(invitee)).toBe('admin')
  })

  it('I6 a list invitation still joins only that list', async () => {
    as('LO')
    const email = `${prefix}-listonly@example.test`
    expect((await request('POST', `/api/v1/lists/${world.L1}/members`, { email })).ok).toBe(true)
    invitee = await prisma.user.create({ data: { email, name: 'List only' }, select: { id: true, email: true } })
    as(invitee)
    expect((await accept(new URL(mails[0].invitationUrl).pathname.split('/').pop()!)).ok).toBe(true)
    expect(await projectRole(invitee)).toBeNull()
    expect(await opens(invitee, world.L1)).toBe(true)
    expect(await opens(invitee, world.L2)).toBe(false)
  })

  it('B9 an invitation is not accepted while the inviter has no project members', async () => {
    const { token } = await invite('v1')
    flags.delete('project_members')
    as(invitee)
    expect((await accept(token)).ok).toBe(false)
    expect(await projectRole(invitee)).toBeNull()
  })

  it('inviting the same address twice is one invitation and one email', async () => {
    as('PO')
    const email = `${prefix}-twice@example.test`
    const first = await TRANSPORTS.v1.add(world.projectId, { email })
    const again = await TRANSPORTS.v1.add(world.projectId, { email: email.toUpperCase() })
    expect(again.body.invitation.id).toBe(first.body.invitation.id)
    expect(mails).toHaveLength(1)
  })

  it('shares the hourly limit with list invitations', async () => {
    const { inviteRateLimiter } = await import('@/lib/rate-limiter')
    const spy = vi.spyOn(inviteRateLimiter, 'checkRateLimitByKeyAsync').mockResolvedValue({ allowed: false, remaining: 0, resetTime: Date.now() + 5000 } as never)
    as('PO')
    expect((await TRANSPORTS.v1.add(world.projectId, { email: `${prefix}-limited@example.test` })).status).toBe(429)
    expect(spy).toHaveBeenCalledWith(`invite:${id('PO')}`)
    spy.mockRestore()
    expect(mails).toEqual([])
  })

  it('the general invitation route cannot make a project invitation', async () => {
    const { POST } = await import('@/app/api/invitations/route')
    const { NextRequest } = await import('next/server')
    as('X')
    const answer = await POST(new NextRequest('http://localhost/api/invitations', {
      method: 'POST',
      body: JSON.stringify({ email: `${prefix}-sneak@example.test`, type: 'PROJECT_SHARING', projectId: world.projectId }),
    }))
    expect(answer.status).toBe(400)
    expect(await prisma.invitation.count({ where: { email: `${prefix}-sneak@example.test` } })).toBe(0)
  })
})

describe('G. a list\'s own people hear about its project people', () => {
  const changes = [
    ['joins', 'project_member_added', () => TRANSPORTS.v1.add(world.projectId, { email: people.X.email }), 'X'],
    ['changes role', 'project_member_updated', () => TRANSPORTS.v1.setRole(world.projectId, id('PM'), 'admin'), 'PM'],
    ['is removed', 'project_member_removed', () => TRANSPORTS.v1.remove(world.projectId, id('PM')), 'PM'],
  ] as const

  it.each(changes)('G7 when somebody %s, the owner and guests of each list refresh that list alone', async (_what, type, change, about) => {
    const { RedisCache } = await import('@/lib/redis')
    const cleared = vi.spyOn(RedisCache.invalidate, 'userListsAllVersions')
    as('PO')
    sent.length = 0
    expect((await change()).ok).toBe(true)
    for (const who of ['LO', 'LA', 'LM', 'LV'] as const) {
      const events = heardBy(who)
      expect(events.map(event => [event.type, event.data.listId])).toEqual([[type, world.L1]])
      expect(events[0].data.userId).toBe(id(about))
      const said = JSON.stringify(events)
      for (const secret of [world.L2, world.L3, 'Budget', 'example.test', 'Launch']) expect(said).not.toContain(secret)
      expect(cleared).toHaveBeenCalledWith(id(who))
    }
    // The project's own people hear once, about the project.
    expect(heardBy('PA').filter(event => event.type === type)).toHaveLength(1)
    cleared.mockRestore()
  })

  it('G2 somebody outside hears nothing', async () => {
    as('PO')
    await TRANSPORTS.v1.setRole(world.projectId, id('PM'), 'admin')
    expect(heardBy('X')).toEqual([])
  })
})
