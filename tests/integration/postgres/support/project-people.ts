/**
 * The people, lists and two transports of the access matrix in docs/specs/PROJECT_MEMBERSHIP.md
 * (ADEV-1581). `v1` calls the route handlers; `MCP` calls the tools through the real MCP client,
 * whose `fetch` reaches those same handlers, so a tool that sends the wrong thing fails here.
 */
import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { customAgentEmail } from '@/lib/brand/agent-emails'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'

export const PEOPLE = ['PO', 'PA', 'PM', 'LO', 'LA', 'LM', 'LV', 'PMLA', 'X'] as const
export type Name = (typeof PEOPLE)[number] | 'AG'
export interface Person { id: string; email: string }
export interface World {
  people: Record<Name, Person>
  projectId: string
  /** L1: LO's, private. L2: its sibling, PO's. L3: public. L9: LO's, in no project. */
  L1: string
  L2: string
  L3: string
  L9: string
}

export async function createPeople(prisma: PrismaClient, prefix: string): Promise<World['people']> {
  const people = {} as World['people']
  for (const name of PEOPLE) {
    people[name] = await prisma.user.create({
      data: buildUserCreate({ email: `${prefix}-${name}@example.test`.toLowerCase(), name }),
      select: { id: true, email: true },
    })
  }
  people.AG = await prisma.user.create({
    data: {
      email: customAgentEmail(`claude-${prefix}`), name: 'agent', isAIAgent: true, aiAgentType: 'openclaw_worker',
      agentOwnerId: people.PM.id, agentKind: 'claude', aiAgentConfig: JSON.stringify({ registeredBy: people.PM.id }),
    },
    select: { id: true, email: true },
  })
  return people
}

export async function createProject(prisma: PrismaClient, people: World['people'], name: string): Promise<World> {
  const project = await prisma.project.create({
    data: {
      name, color: '#3b82f6', ownerId: people.PO.id,
      members: {
        create: [
          { userId: people.PO.id, role: 'admin' },
          { userId: people.PA.id, role: 'admin' },
          { userId: people.PM.id, role: 'member' },
          { userId: people.PMLA.id, role: 'member' },
        ],
      },
    },
  })
  const inProject = { project: { connect: { id: project.id } } }
  const list = async (owner: Person, overrides: Parameters<typeof buildListCreate>[1]) =>
    (await prisma.taskList.create({ data: buildListCreate(owner.id, overrides) })).id
  return {
    people,
    projectId: project.id,
    L1: await list(people.LO, {
      name: 'Design', ...inProject,
      listMembers: {
        create: [
          { userId: people.LA.id, role: 'admin' },
          { userId: people.LM.id, role: 'member' },
          { userId: people.LV.id, role: 'viewer' },
          { userId: people.PMLA.id, role: 'admin' },
        ],
      },
    }),
    L2: await list(people.PO, { name: 'Budget', ...inProject }),
    L3: await list(people.PO, { name: 'Open', privacy: 'PUBLIC', publicListType: 'copy_only', ...inProject }),
    L9: await list(people.LO, { name: 'Outside' }),
  }
}

type Handler = (req: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>
type RouteModule = Record<string, unknown>

/** The routes the matrix reaches, most specific first. */
const ROUTES: Array<[RegExp, string[], () => Promise<RouteModule>]> = [
  [/^\/api\/v1\/projects\/([^/]+)\/members\/([^/]+)$/, ['id', 'userId'], () => import('@/app/api/v1/projects/[id]/members/[userId]/route')],
  [/^\/api\/v1\/projects\/([^/]+)\/members$/, ['id'], () => import('@/app/api/v1/projects/[id]/members/route')],
  [/^\/api\/v1\/projects\/([^/]+)\/leave$/, ['id'], () => import('@/app/api/v1/projects/[id]/leave/route')],
  [/^\/api\/v1\/projects\/([^/]+)\/invitations\/([^/]+)$/, ['id', 'invitationId'], () => import('@/app/api/v1/projects/[id]/invitations/[invitationId]/route')],
  [/^\/api\/v1\/projects\/([^/]+)$/, ['id'], () => import('@/app/api/v1/projects/[id]/route')],
  [/^\/api\/v1\/lists\/([^/]+)\/members\/([^/]+)$/, ['id', 'userId'], () => import('@/app/api/v1/lists/[id]/members/[userId]/route')],
  [/^\/api\/v1\/lists\/([^/]+)\/members$/, ['id'], () => import('@/app/api/v1/lists/[id]/members/route')],
  [/^\/api\/v1\/lists\/([^/]+)\/leave$/, ['id'], () => import('@/app/api/v1/lists/[id]/leave/route')],
  [/^\/api\/v1\/lists\/([^/]+)$/, ['id'], () => import('@/app/api/v1/lists/[id]/route')],
  [/^\/api\/v1\/lists$/, [], () => import('@/app/api/v1/lists/route')],
  [/^\/api\/v1\/users\/search$/, [], () => import('@/app/api/v1/users/search/route')],
  [/^\/api\/invitations\/([^/]+)$/, ['token'], () => import('@/app/api/invitations/[token]/route')],
]

/** Send one request to the handler that serves it. */
export async function dispatch(path: string, init: { method?: string; body?: string } = {}): Promise<Response> {
  const url = new URL(path, 'http://localhost')
  const method = init.method ?? 'GET'
  for (const [pattern, names, load] of ROUTES) {
    const match = pattern.exec(url.pathname)
    if (!match) continue
    const handler = (await load())[method] as Handler
    const params = Object.fromEntries(names.map((name, i) => [name, decodeURIComponent(match[i + 1])]))
    const request = new NextRequest(url, {
      method, ...(init.body ? { body: init.body, headers: { 'content-type': 'application/json' } } : {}),
    })
    return handler(request, { params: Promise.resolve(params) })
  }
  throw new Error(`no route for ${url.pathname}`)
}

export interface Answer { ok: boolean; status?: number; code?: string; error?: string; body: any }

export async function request(method: string, path: string, body?: object): Promise<Answer> {
  const response = await dispatch(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) })
  const answer = await response.json()
  return { ok: response.ok, status: response.status, code: answer.code, error: answer.error, body: answer }
}

/** Call an MCP tool as an agent would; its refusal carries the API's code in brackets. */
async function tool(name: string, args: object): Promise<Answer> {
  const { OAuthAPIClient } = await import('@/mcp/oauth-api-client')
  const { callProjectMembersTool } = await import('@/mcp/project-members-tool')
  const client = new OAuthAPIClient('http://localhost', undefined, undefined, 'test-token')
  try {
    const result = await callProjectMembersTool(client, name as never, args)
    return { ok: true, body: JSON.parse(result.content[0].text) }
  } catch (error) {
    const message = (error as Error).message
    return { ok: false, error: message, code: /\(([A-Z_]+)\)$/.exec(message)?.[1], body: {} }
  }
}

type AddWho = { userId: string } | { email: string }
export interface Transport {
  see(projectId: string): Promise<Answer>
  add(projectId: string, who: AddWho, role?: string): Promise<Answer>
  setRole(projectId: string, userId: string, role: string): Promise<Answer>
  remove(projectId: string, userId: string, alsoFromLists?: boolean): Promise<Answer>
  roster(listId: string): Promise<Answer>
}

export const TRANSPORTS: Record<'v1' | 'MCP', Transport> = {
  v1: {
    see: projectId => request('GET', `/api/v1/projects/${projectId}/members`),
    add: (projectId, who, role) => request('POST', `/api/v1/projects/${projectId}/members`, { ...who, role }),
    setRole: (projectId, userId, role) => request('PATCH', `/api/v1/projects/${projectId}/members/${userId}`, { role }),
    remove: (projectId, userId, also) =>
      request('DELETE', `/api/v1/projects/${projectId}/members/${userId}${also ? '?alsoFromLists=true' : ''}`),
    roster: listId => request('GET', `/api/v1/lists/${listId}/members`),
  },
  MCP: {
    see: projectId => tool('get_project_members', { projectId }),
    add: (projectId, who, role) => tool('add_project_member', { projectId, ...who, role }),
    setRole: (projectId, userId, role) => tool('update_project_member', { projectId, userId, role }),
    remove: (projectId, userId, alsoFromLists) => tool('remove_project_member', { projectId, userId, alsoFromLists }),
    roster: listId => tool('get_list_members', { listId }),
  },
}
export const VIA = ['v1', 'MCP'] as const
