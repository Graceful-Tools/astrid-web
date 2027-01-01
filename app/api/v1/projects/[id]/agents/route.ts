/**
 * GET /api/v1/projects/:id/agents — which agents are alive in this project (ADEV-1684).
 *
 * The same `{ roster }` as GET /api/v1/lists/:id/agents, over the project's lists the caller may
 * see: each agent once, last seen when it was last on any of them, with the task it holds. For the
 * people in the project; anybody else is answered as if it did not exist.
 */
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { loadProjectAgentRoster } from '@/services/agent-presence.service'

type RouteContext = { params: Promise<{ id: string }> }

export const GET = withAuth<RouteContext>(
  { scopes: ['projects:read', 'lists:read'], tag: 'v1.projects.agents' },
  async (_req, auth, { params }) => {
    const { id } = await params
    const roster = await loadProjectAgentRoster(id, auth.userId)
    if (!roster) return NextResponse.json({ error: 'Project not found' }, { status: 404 })
    return NextResponse.json({ roster })
  },
)
