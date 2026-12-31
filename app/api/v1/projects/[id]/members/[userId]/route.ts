/**
 * One person in a project, API v1 (ADEV-1581, docs/specs/PROJECT_MEMBERSHIP.md)
 *
 * PATCH  /api/v1/projects/:id/members/:userId { role } -> { member }
 * DELETE /api/v1/projects/:id/members/:userId[?alsoFromLists=true] -> { stillOnLists: [{ id, name }] }
 *
 * Removing somebody ends their access to every list in the project, except where they have a seat of
 * their own: those lists are answered in `stillOnLists`.
 */
import { withAuth } from '@/lib/api-auth-wrapper'
import { jsonBody, projectMemberRoute } from '@/lib/project-member-routes'
import { changeProjectMemberRole, removeProjectMember } from '@/services/project-member.service'

type RouteContext = { params: Promise<{ id: string; userId: string }> }

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const PATCH = withAuth<RouteContext>(
  { scopes: ['projects:write'], tag: 'v1.projects.members.id' },
  async (req, auth, { params }) => {
    const { id: projectId, userId } = await params
    const { role } = await jsonBody(req)
    return projectMemberRoute(auth, async actor => ({
      member: await changeProjectMemberRole({ projectId, userId, role, actor }),
    }))
  },
)

export const DELETE = withAuth<RouteContext>(
  { scopes: ['projects:write'], tag: 'v1.projects.members.id' },
  async (req, auth, { params }) => {
    const { id: projectId, userId } = await params
    const alsoFromLists = new URL(req.url).searchParams.get('alsoFromLists') === 'true'
    return projectMemberRoute(auth, actor => removeProjectMember({ projectId, userId, alsoFromLists, actor }))
  },
)
