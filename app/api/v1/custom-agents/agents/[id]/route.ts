/**
 * PATCH /api/v1/custom-agents/agents/:id - Change your own agent
 *   { name?: string | null, kind?, image?, workFrom?: { "<list id>": "onlyMe" | "everyoneOnList" },
 *     projectWorkFrom?: { "<project id>": "onlyMe" | "everyoneOnList" } }
 * DELETE /api/v1/custom-agents/agents/:id - Remove a Custom Agent
 *
 * Auth: its owner only
 */

import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { PERSONAL_AGENT_SELECT, PERSONAL_AGENT_TYPE, personalAgentOwnerId } from '@/lib/custom-agents/personal-agent'
import { updateAgentProfile } from '@/services/agent-profile.service'
import { withAuth } from '@/lib/api-auth-wrapper'
import { deleteCustomAgent } from '@/lib/custom-agents/delete-agent'
import { createLogger } from '@/lib/logger'

const log = createLogger('v1.custom-agents.agents.id')

type RouteContext = { params: Promise<{ id: string }> }

export const PATCH = withAuth<RouteContext>(
  { tag: 'v1.custom-agents.agents.id', capability: 'integrationCustomAgents' },
  async (req, auth, { params }) => {
    const { id } = await params

    const agent = await prisma.user.findUnique({
      where: { id },
      select: { ...PERSONAL_AGENT_SELECT, image: true, agentOwner: { select: { id: true, name: true, email: true, locale: true } } },
    })

    if (
      !agent || agent.aiAgentType !== PERSONAL_AGENT_TYPE ||
      personalAgentOwnerId({ ...agent, isAIAgent: true }) !== auth.userId
    ) {
      return NextResponse.json({ error: 'Agent not found' }, { status: 404 })
    }

    const body = await req.json()
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 })
    }

    // An agent whose owner is still only in its config has no owner record to name it by.
    const owner = agent.agentOwner ?? { id: auth.userId, name: auth.user?.name ?? null, email: auth.user?.email ?? null, locale: null }
    const updated = await updateAgentProfile({ ...agent, isAIAgent: true, agentOwner: owner }, body, owner)
    if (!updated.ok) return NextResponse.json({ error: updated.error }, { status: updated.status })

    log.info({ agentEmail: agent.email, updatedBy: auth.user.email }, 'Updated agent profile')
    return NextResponse.json({ success: true, name: updated.name, image: updated.image })
  }
)

export const DELETE = withAuth<RouteContext>(
  { tag: 'v1.custom-agents.agents.id', capability: 'integrationCustomAgents' },
  async (_req, auth, { params }) => {
    const { id } = await params

    const deleted = await deleteCustomAgent(auth.userId, id, auth.user.email)
    if (!deleted) {
      return NextResponse.json({ error: 'Agent not found' }, { status: 404 })
    }

    return NextResponse.json({ success: true })
  }
)
