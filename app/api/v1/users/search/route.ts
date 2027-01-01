/**
 * GET /api/v1/users/search
 *
 * Type-ahead user search scoped by list/task context, including AI-agent
 * inclusion when the user has API keys configured for them. The legacy
 * /api/users/search it mirrored was deleted (AWTD-839).
 *
 * Query params:
 *   q          — search term (min 2 chars unless taskId/listIds/includeAIAgents set)
 *   taskId     — limit to users with access to the lists this task belongs to
 *   listIds    — comma-separated list IDs to scope by
 *   includeAIAgents — include AI agents the user has API keys for (My Tasks flow)
 */

import { agentMailboxFromEmail } from '@/lib/brand/agent-emails'
import { pickerAgents } from '@/lib/custom-agents/agent-picker'
import { listMyCustomAgentUsers } from '@/lib/custom-agents/list-my-agents'
import { findProjectPeople, resolveSearchListIds } from '@/lib/user-search-scope'
import {
  agentEligibility,
  getAssignableAgentEmails,
  getNotConnectedAgentEmails,
  getOffAgentEmails,
  getOfferableAgentEmails,
  loadAgentSettings,
} from '@/lib/ai/assignable-agents'
import { ensureOfferedAgentUsers } from '@/lib/ai/ensure-agent-user'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { prisma } from '@/lib/prisma'
import { isCodingAgent } from '@/lib/ai-agent-utils'
import { createLogger } from '@/lib/logger'

const log = createLogger('v1.users.search')

interface UserSearchResult {
  id: string
  name: string | null
  email: string
  image: string | null
  isAIAgent?: boolean
  aiAgentType?: string | null
}

// Which agents exist is configuration; see lib/ai/assignable-agents.ts. Task 97208a72.
const AI_AGENT_EMAILS = getAssignableAgentEmails()

// Agents are a small configured set, never paged: a cap here silently dropped
// the ones past it (ADEV-1147). Ordered so the picker's list is stable.
const AGENT_ORDER = [{ name: 'asc' as const }, { id: 'asc' as const }]
const MAX_PEOPLE = 10

export const dynamic = 'force-dynamic'

export const GET = withAuth(
  { scopes: ['user:read'], tag: 'v1.users.search' },
  async (req, auth) => {
    try {
      const { searchParams } = new URL(req.url)
      const query = searchParams.get('q')
      const taskId = searchParams.get('taskId')
      const listIds = searchParams.get('listIds')?.split(',').filter(Boolean)
      const includeAIAgents = searchParams.get('includeAIAgents') === 'true'

      const allowEmptyQuery = !!taskId || (listIds?.length ?? 0) > 0 || includeAIAgents
      if (!allowEmptyQuery && (!query || query.length < 2)) {
        return NextResponse.json({
          users: [],
          listMemberCount: 0,
          meta: { apiVersion: 'v1' as const, authSource: auth.source },
        })
      }

      let listMembers: UserSearchResult[] = []

      // Only lists this caller actually belongs to. `listIds` and `taskId`
      // arrive from the query string, and this endpoint returns members'
      // EMAIL ADDRESSES — so taking them at face value let anyone holding a
      // list id enumerate that list's members. (Task e0613ae5.)
      const relevantListIds = await resolveSearchListIds({
        userId: auth.userId,
        listIds,
        taskId,
      })

      const listAccessCondition = {
        OR: [
          { ownedLists: { some: { id: { in: relevantListIds } } } },
          { listMemberships: { some: { listId: { in: relevantListIds } } } },
        ],
      }

      if (relevantListIds.length > 0) {
        const nameSearch = query ? {
          OR: [
            { name: { contains: query, mode: 'insensitive' as const } },
            { email: { contains: query, mode: 'insensitive' as const } },
          ],
        } : {}
        // People only. Agents come from the agent query below, which leaves out the ones the viewer
        // turned Off; found here they carried no `isAIAgent` and read as people (ADEV-1468).
        const where = {
          isAIAgent: false,
          ...(query ? { AND: [listAccessCondition, nameSearch] } : listAccessCondition),
        }
        listMembers = await prisma.user.findMany({
          where,
          select: { id: true, name: true, email: true, image: true },
          take: MAX_PEOPLE,
        })
        // Then the people who are on the list through its project, in what room is left.
        const found = new Set(listMembers.map(member => member.id))
        const throughProject = await findProjectPeople({ userId: auth.userId, listIds: relevantListIds, query, limit: MAX_PEOPLE * 2 })
        listMembers = [...listMembers, ...throughProject.filter(person => !found.has(person.id))].slice(0, MAX_PEOPLE)
      }

      // The caller's agent settings, read once and handed to every question below (ADEV-1476).
      const settings = relevantListIds.length > 0 || includeAIAgents ? await loadAgentSettings(auth.userId) : null
      const off = new Set(settings ? await getOffAgentEmails(auth.userId, settings) : [])

      let aiAgents: UserSearchResult[] = []
      if (relevantListIds.length > 0) {
        const conds: object[] = []
        if (query && query.length >= 2) {
          conds.push({
            OR: [
              { name: { contains: query, mode: 'insensitive' as const } },
              { email: { contains: query, mode: 'insensitive' as const } },
            ],
          })
        } else if (allowEmptyQuery) {
          conds.push({})
        }
        if (conds.length > 0) {
          aiAgents = await prisma.user.findMany({
            where: {
              AND: [
                { isAIAgent: true }, { isActive: true },
                {
                  OR: [
                    { email: { in: AI_AGENT_EMAILS } },
                    // Custom Agents are matched by type, never by address suffix (ADEV-1184).
                    { aiAgentType: 'openclaw_worker' },
                    // The built-in assistant: not a configured agent address, and never Off.
                    { aiAgentType: 'astrid_agent' },
                  ],
                },
                // By a seat, or through the list's project (ADEV-1683).
                {
                  OR: [
                    ...listAccessCondition.OR,
                    { projectMemberships: { some: { project: { lists: { some: { id: { in: relevantListIds } } } } } } },
                  ],
                },
                ...conds,
              ],
            },
            select: { id: true, name: true, email: true, image: true, isAIAgent: true, aiAgentType: true },
            orderBy: AGENT_ORDER,
          })
          // An agent the viewer turned Off is out of every picker, even as a list member (ADEV-1184).
          aiAgents = aiAgents.filter(agent => agentEligibility(agent, { off }).reason !== 'off')
        }
      }

      const memberIds = new Set([...listMembers, ...aiAgents].map(member => member.id))

      // Scoped to a task or list, the picker offers its members only (ADEV-1184). Offering agents
      // beyond the list is for the pickers with no list, such as adding an agent to one. A saved
      // filter counts as no list: it has no members to offer (ADEV-1202).
      const listScoped = relevantListIds.length > 0 && (await prisma.taskList.findMany({
        where: { id: { in: relevantListIds }, isVirtual: false },
        select: { id: true },
        take: 1,
      })).length > 0

      if (settings && includeAIAgents && !listScoped) {
        const availableEmails = await getOfferableAgentEmails(auth.userId, settings)

        // An agent this user may be offered but that has no User row yet is
        // invisible here, and looks to them like the agent does not exist.
        // That is exactly what happened to muse@ (AWTD-992): the offer list had
        // it, production had no row, and the list-settings picker never showed
        // it. Seeding is scripts/create-specific-ai-agents.ts, but lazily
        // creating the row is what lib/ai/ensure-agent-user.ts is FOR — "a
        // manual step that is easy to forget on a new environment". This was
        // the last agent surface still waiting for someone to remember.
        await ensureOfferedAgentUsers(availableEmails)

        // A Custom Agent is offered only to the user who registered it. Matching the
        // address suffix put every user's Custom Agents in everyone's picker (ADEV-1184).
        const ownCustomAgentIds = (await listMyCustomAgentUsers(auth.userId, 'users-search')).map(a => a.id)

        if (availableEmails.length > 0 || ownCustomAgentIds.length > 0) {
          const conds: object[] = []
          if (query && query.length >= 2) {
            conds.push({
              OR: [
                { name: { contains: query, mode: 'insensitive' as const } },
                { email: { contains: query, mode: 'insensitive' as const } },
              ],
            })
          }
          aiAgents = await prisma.user.findMany({
            where: {
              AND: [
                { isAIAgent: true }, { isActive: true },
                {
                  OR: [
                    { email: { in: availableEmails } },
                    { id: { in: ownCustomAgentIds } },
                  ],
                },
                ...conds,
              ],
            },
            select: { id: true, name: true, email: true, image: true, isAIAgent: true, aiAgentType: true },
            orderBy: AGENT_ORDER,
          })
        }
      }

      // ADEV-414: an agent with no connection stays visible but is not assignable.
      // The picker shows it as "Connect to use", so it is flagged rather than dropped.
      const notConnected = new Set(
        settings && (includeAIAgents || aiAgents.length > 0) ? await getNotConnectedAgentEmails(auth.userId, settings) : [],
      )
      // An Off agent is out of every picker (ADEV-1184): "Connect to use" is for agents the
      // user has not turned off.
      const unconnectedOffered = [...notConnected].filter(email => !off.has(email))
      if (includeAIAgents && !listScoped && unconnectedOffered.length > 0) {
        await ensureOfferedAgentUsers(unconnectedOffered)
        const unconnected = await prisma.user.findMany({
          where: {
            AND: [
              { isAIAgent: true }, { isActive: true },
              { email: { in: unconnectedOffered } },
              ...(query && query.length >= 2
                ? [{
                    OR: [
                      { name: { contains: query, mode: 'insensitive' as const } },
                      { email: { contains: query, mode: 'insensitive' as const } },
                    ],
                  }]
                : []),
            ],
          },
          select: { id: true, name: true, email: true, image: true, isAIAgent: true, aiAgentType: true },
          orderBy: AGENT_ORDER,
        })
        const have = new Set(aiAgents.map(a => a.id))
        aiAgents = [...aiAgents, ...unconnected.filter(a => !have.has(a.id))]
      }

      const currentUser = await prisma.user.findUnique({
        where: { id: auth.userId },
        select: { id: true, name: true, email: true, image: true },
      })

      const allUsers: UserSearchResult[] = []
      const seen = new Set<string>()
      for (const a of aiAgents) {
        if (!seen.has(a.id)) { seen.add(a.id); allUsers.push(a) }
      }
      for (const m of listMembers) {
        if (!seen.has(m.id)) { seen.add(m.id); allUsers.push(m) }
      }
      if (currentUser && !seen.has(currentUser.id)) {
        seen.add(currentUser.id); allUsers.push(currentUser)
      }

      // Only people are capped; every agent stays in the answer (ADEV-1147).
      const agentCount = allUsers.filter(u => u.isAIAgent).length
      const personal = await pickerAgents(allUsers, auth.userId, relevantListIds)
      const usersWithMetadata = allUsers.slice(0, agentCount + MAX_PEOPLE).map(user => {
        const isAnyAIAgent = !!user.isAIAgent
        // An agent row seeded without an image still shows its brand icon (ADEV-55).
        const agentMailbox = isAnyAIAgent && !user.image ? agentMailboxFromEmail(user.email) : null
        return {
          ...user,
          ...(agentMailbox ? { image: `/api/v1/agent-icon/${agentMailbox}` } : {}),
          isListMember: memberIds.has(user.id),
          // Whose agent, which tool, and whether this caller may give it work (ADEV-1378).
          ...(personal.has(user.id) ? { agent: personal.get(user.id) } : {}),
          ...(isAnyAIAgent
            ? {
                isConnected: agentEligibility(user, { off, notConnected }).connection === 'connected',
                // On a list, every agent found is a member of it; elsewhere there is no list to be on.
                ...(listScoped ? { isOnList: true } : {}),
              }
            : {}),
          isCodingAgent: isCodingAgent(user),
        }
      })

      return NextResponse.json({
        users: usersWithMetadata,
        listMemberCount: memberIds.size,
        meta: { apiVersion: 'v1' as const, authSource: auth.source },
      })
    } catch (error) {
      log.error({ err: error }, 'Error searching users')
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
)
