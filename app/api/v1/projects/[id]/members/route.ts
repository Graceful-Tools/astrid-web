/**
 * A project's people API v1 (ADEV-1581, docs/specs/PROJECT_MEMBERSHIP.md)
 *
 * GET  /api/v1/projects/:id/members -> { members: [{ user, role }], canManage, invitations? }
 * POST /api/v1/projects/:id/members { userId | email, role? } -> { member } or { invitation }
 *
 * People in a project are on every list in it. `invitations` is there only for somebody who may
 * manage them. The rules live in services/project-member.service.ts, which MCP reaches through here.
 */
import { withAuth } from '@/lib/api-auth-wrapper'
import { jsonBody, projectMemberRoute } from '@/lib/project-member-routes'
import { addProjectMember, readProjectMembers } from '@/services/project-member.service'

type RouteContext = { params: Promise<{ id: string }> }

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withAuth<RouteContext>(
  { scopes: ['projects:read'], tag: 'v1.projects.members' },
  async (_req, auth, { params }) => {
    const { id } = await params
    return projectMemberRoute(auth, actor => readProjectMembers(id, actor.id))
  },
)

export const POST = withAuth<RouteContext>(
  { scopes: ['projects:write'], tag: 'v1.projects.members' },
  async (req, auth, { params }) => {
    const { id: projectId } = await params
    const { userId, email, role } = await jsonBody(req)
    return projectMemberRoute(auth, actor => addProjectMember({ projectId, actor, userId, email, role }))
  },
)
