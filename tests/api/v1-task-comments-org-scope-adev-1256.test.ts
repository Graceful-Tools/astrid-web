/**
 * ADEV-1256: GET /api/v1/tasks/:id/comments applies the organization rule for public lists
 * (ADEV-886). Comments carry author emails, so an outsider who has a task id must not read them.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockPrisma } from '../setup'
import { GET } from '@/app/api/v1/tasks/[id]/comments/route'
import { getUserInstallationIds } from '@/lib/public-list-org-access'
import { callRoute, listRow, resetRouteHarness, signIn, taskOnList } from '../utils/route-harness'

vi.mock('@/lib/api-auth-middleware', async () =>
  (await import('../utils/route-harness')).authMiddlewareMock()
)
vi.mock('@/lib/public-list-org-access', () => ({ getUserInstallationIds: vi.fn() }))

const prisma = mockPrisma as any
const ORG = 4242

const publicTask = (githubInstallationId: number | null) =>
  taskOnList({
    lists: [
      {
        ...listRow({ privacy: 'PUBLIC', publicListType: 'copy_only' }),
        project: githubInstallationId === null ? null : { githubInstallationId },
      },
    ],
  })

const getComments = () => callRoute(GET as never, { path: '/api/v1/tasks/task-1/comments', id: 'task-1' })

beforeEach(() => {
  resetRouteHarness()
  signIn({ userId: 'stranger', scopes: ['comments:read'] })
  prisma.comment.findMany.mockResolvedValue([])
})

describe('GET /api/v1/tasks/:id/comments on a public list (ADEV-1256)', () => {
  it('refuses an outsider on a list inside an organization', async () => {
    vi.mocked(getUserInstallationIds).mockResolvedValue([])
    prisma.task.findUnique.mockResolvedValue(publicTask(ORG))
    const { status } = await getComments()
    expect(status).toBe(404)
    expect(prisma.comment.findMany).not.toHaveBeenCalled()
  })

  it('allows a member of that organization', async () => {
    vi.mocked(getUserInstallationIds).mockResolvedValue([ORG])
    prisma.task.findUnique.mockResolvedValue(publicTask(ORG))
    const { status } = await getComments()
    expect(status).toBe(200)
  })

  it('keeps an ordinary personal public list open to everyone', async () => {
    vi.mocked(getUserInstallationIds).mockResolvedValue([])
    prisma.task.findUnique.mockResolvedValue(publicTask(null))
    const { status } = await getComments()
    expect(status).toBe(200)
  })
})
