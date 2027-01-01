/**
 * GET /api/v1/custom-agents/agents
 *
 * List the current user's registered Custom Agents.
 */

import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { agentLists, agentProjects } from '@/services/agent-profile.service'
import { listMyCustomAgentUsers } from '@/lib/custom-agents/list-my-agents'
import { personalAgentChosenName, personalAgentKind } from '@/lib/custom-agents/personal-agent'
import { withAuth } from '@/lib/api-auth-wrapper'

export const GET = withAuth(
  { tag: 'v1.custom-agents.agents', capability: 'integrationCustomAgents' },
  async (_req, auth) => {
    const myAgents = await listMyCustomAgentUsers(auth.userId, 'v1/custom-agents/agents GET')

    const agentIds = myAgents.map(agent => agent.id)
    const [lists, projects] = await Promise.all([agentLists(agentIds), agentProjects(agentIds)])

    // Fetch OAuth client status for each agent
    const agents = await Promise.all(
      myAgents.map(async (agent) => {
        const oauthClient = await prisma.oAuthClient.findFirst({
          where: { userId: agent.id, isActive: true },
          select: { clientId: true, lastUsedAt: true, createdAt: true },
        })

        const config = agent.config

        const lastActiveAt = oauthClient?.lastUsedAt
        const isActive = lastActiveAt && (Date.now() - new Date(lastActiveAt).getTime()) < 24 * 60 * 60 * 1000

        return {
          id: agent.id,
          email: agent.email,
          name: agent.name,
          image: agent.image || null,
          agentName: config.agentName || agent.email?.split('.oc@')[0] || '',
          // ADEV-1378: whose it is, which tool, the name its owner chose (null: the rule's name),
          // and who may give it work on each list it is on.
          ownerId: auth.userId,
          kind: personalAgentKind(agent),
          chosenName: personalAgentChosenName(agent),
          lists: lists.get(agent.id) ?? [],
          // The same for each project it is in (ADEV-1683). A seat on a list keeps its own choice there.
          projects: projects.get(agent.id) ?? [],
          status: isActive ? 'active' : 'idle',
          registeredAt: config.registeredAt || agent.createdAt?.toISOString(),
          lastActiveAt: lastActiveAt?.toISOString() || null,
          oauthClientId: oauthClient?.clientId || null,
        }
      })
    )

    return NextResponse.json({ agents })
  }
)
