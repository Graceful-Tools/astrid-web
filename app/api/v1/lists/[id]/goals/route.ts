/**
 * GET /api/v1/lists/:id/goals — the goals and guardrails that apply to this list (ADEV-179)
 * PUT /api/v1/lists/:id/goals { goals, guardrails } — replace them, from the list (ADEV-476)
 *
 * For agents and clients that start from a list. GET answers `{ listId, projectId, projectName,
 * goals, guardrails, canEdit }` to anyone with a role on the list; a list with no goals anywhere
 * answers empty lists and `projectId: null`. PUT is for whoever manages the list, never an agent.
 * A list in a project edits that project's goals; a list in none gets a project of its own the first
 * time something is stated, which is neither a board nor a group.
 */
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { agentGoalsWriteRefusal, goalsResponse } from '@/lib/api/project-goals-response'
import { getListGoals, setListGoals } from '@/services/project-goals.service'

type RouteContext = { params: Promise<{ id: string }> }

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withAuth<RouteContext>(
  { scopes: ['lists:read'], tag: 'v1.lists.goals' },
  async (_req, auth, { params }) => {
    const { id } = await params
    return goalsResponse(await getListGoals(id, auth.userId), auth)
  },
)

export const PUT = withAuth<RouteContext>(
  { scopes: ['lists:write'], tag: 'v1.lists.goals' },
  async (req, auth, { params }) => {
    const refusal = agentGoalsWriteRefusal(auth)
    if (refusal) return refusal
    const { id } = await params
    const text = await req.text()
    let body: unknown
    try {
      body = text ? JSON.parse(text) : undefined
    } catch {
      return NextResponse.json({ error: 'Send { goals, guardrails } as JSON' }, { status: 400 })
    }
    if (body === undefined || (body !== null && (typeof body !== 'object' || Array.isArray(body)))) {
      return NextResponse.json({ error: 'Send { goals, guardrails }, or null to clear them' }, { status: 400 })
    }
    return goalsResponse(await setListGoals(id, auth.userId, body), auth)
  },
)
