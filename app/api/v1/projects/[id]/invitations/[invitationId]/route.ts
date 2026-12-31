/**
 * A pending project invitation, API v1 (ADEV-1581)
 *
 * PATCH  /api/v1/projects/:id/invitations/:invitationId { role } -> { invitation }
 * DELETE /api/v1/projects/:id/invitations/:invitationId -> { success: true }
 *
 * For the project's owner and admins. It is made by POST /api/v1/projects/:id/members.
 */
import { withAuth } from '@/lib/api-auth-wrapper'
import { jsonBody, projectMemberRoute } from '@/lib/project-member-routes'
import { changeProjectInvitation } from '@/services/project-member.service'

type RouteContext = { params: Promise<{ id: string; invitationId: string }> }

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const PATCH = withAuth<RouteContext>(
  { scopes: ['projects:write'], tag: 'v1.projects.invitations.id' },
  async (req, auth, { params }) => {
    const { id: projectId, invitationId } = await params
    const { role } = await jsonBody(req)
    return projectMemberRoute(auth, async actor => ({
      // `null` cancels, and only DELETE may do that.
      invitation: await changeProjectInvitation({ projectId, invitationId, role: role ?? '', actor }),
    }))
  },
)

export const DELETE = withAuth<RouteContext>(
  { scopes: ['projects:write'], tag: 'v1.projects.invitations.id' },
  async (_req, auth, { params }) => {
    const { id: projectId, invitationId } = await params
    return projectMemberRoute(auth, async actor => {
      await changeProjectInvitation({ projectId, invitationId, role: null, actor })
      return { success: true }
    })
  },
)
