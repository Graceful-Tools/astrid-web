/**
 * POST /api/v1/projects/:id/leave -> { stillOnLists: [{ id, name }] } (ADEV-1581)
 *
 * Leave a project, and every list in it that the caller has no seat of their own on. The owner
 * cannot leave: 409 `PROJECT_OWNER_FIXED`.
 */
import { withAuth } from '@/lib/api-auth-wrapper'
import { projectMemberRoute } from '@/lib/project-member-routes'
import { removeProjectMember } from '@/services/project-member.service'

type RouteContext = { params: Promise<{ id: string }> }

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const POST = withAuth<RouteContext>(
  { scopes: ['projects:write'], tag: 'v1.projects.leave' },
  async (_req, auth, { params }) => {
    const { id: projectId } = await params
    return projectMemberRoute(auth, actor => removeProjectMember({ projectId, userId: actor.id, actor }))
  },
)
