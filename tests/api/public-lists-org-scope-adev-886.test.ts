/**
 * ADEV-886: a public list inside an organization is visible to that organization's
 * members only. The clause itself is proven against real rows in
 * tests/integration/postgres/public-list-org-scope.test.ts; here every public read
 * is held to using it, so a new route cannot quietly list every business's lists.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/api-auth-wrapper', () => ({
  withAuth: (_opts: unknown, handler: (...args: unknown[]) => unknown) =>
    (req: NextRequest) => handler(req, { userId: 'user-a', scopes: ['lists:read', 'public:read'], source: 'oauth' }),
}))

const listFindMany = vi.hoisted(() => vi.fn())
const taskFindMany = vi.hoisted(() => vi.fn())
const accessFindMany = vi.hoisted(() => vi.fn())
vi.mock('@/lib/prisma', () => ({
  prisma: {
    taskList: { findMany: listFindMany },
    task: { findMany: taskFindMany },
    gitHubInstallationAccess: { findMany: accessFindMany },
  },
}))
vi.mock('@/lib/task-count-utils', () => ({
  getTaskCountInclude: () => ({}),
  getMultipleListTaskCounts: vi.fn().mockResolvedValue({}),
}))
vi.mock('@/lib/api-auth-middleware', () => ({ getDeprecationWarning: () => null }))

const ORG_A = 7001

/** Every where-clause fragment, flattened, so the assertion survives AND/OR nesting. */
const flat = (value: unknown) => JSON.stringify(value)

beforeEach(() => {
  vi.clearAllMocks()
  listFindMany.mockResolvedValue([])
  taskFindMany.mockResolvedValue([])
  accessFindMany.mockResolvedValue([{ installationId: ORG_A }])
})

describe('public reads are scoped to the caller\'s organizations (ADEV-886)', () => {
  it('GET /api/v1/public/lists only matches lists outside any org or inside the caller\'s', async () => {
    const { GET } = await import('@/app/api/v1/public/lists/route')
    await GET(new NextRequest('http://localhost/api/v1/public/lists'), undefined as never)
    const where = flat(listFindMany.mock.calls[0][0].where)
    expect(where).toContain('"githubInstallationId":null')
    expect(where).toContain(`"githubInstallationId":{"in":[${ORG_A}]}`)
    expect(where).toContain('"privacy":"PUBLIC"')
    // the existing exclusion of the caller's own lists still applies
    expect(where).toContain('"ownerId":{"not":"user-a"}')
  })

  it('a user in no organization matches only lists outside an org', async () => {
    accessFindMany.mockResolvedValue([])
    const { GET } = await import('@/app/api/v1/public/lists/route')
    await GET(new NextRequest('http://localhost/api/v1/public/lists'), undefined as never)
    const where = flat(listFindMany.mock.calls[0][0].where)
    expect(where).toContain('"githubInstallationId":null')
    expect(where).not.toContain('"in":')
  })

  it('GET /api/v1/public/tasks applies the same scope to tasks and their lists', async () => {
    const { GET } = await import('@/app/api/v1/public/tasks/route')
    await GET(new NextRequest('http://localhost/api/v1/public/tasks'), undefined as never)
    const args = taskFindMany.mock.calls[0][0]
    expect(flat(args.where)).toContain(`"githubInstallationId":{"in":[${ORG_A}]}`)
    expect(flat(args.include.lists.where)).toContain(`"githubInstallationId":{"in":[${ORG_A}]}`)
  })
})
