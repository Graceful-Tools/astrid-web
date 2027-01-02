/**
 * POST /api/v1/custom-agents/register
 *
 * Register a Custom Agent identity. The compatibility phase continues to create
 * a {name}.oc@<agent domain> user and OAuth client credentials for the agent.
 *
 * Auth: OAuth Bearer token or session (user must be authenticated)
 * Body: { kind: "claude" | "copilot" | "codex" | "gemini" | "muse" | "custom", name?: string, listIds?: string[] }
 *   or, as before kinds: { agentName: string, listIds?: string[] }
 * An agent takes work from its owner only, until the owner opens it to a list (PATCH agents/:id).
 * Returns: { agent, oauth, config }
 */

import { BRAND } from '@/lib/brand/config'
import { customAgentEmail } from '@/lib/brand/agent-emails'
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { createOAuthClient } from '@/lib/oauth/oauth-client-manager'
import { SCOPE_GROUPS } from '@/lib/oauth/oauth-scopes'
import { checkAgentRateLimit, addRateLimitHeaders, AGENT_RATE_LIMITS } from '@/lib/agent-rate-limiter'
import { withAuth } from '@/lib/api-auth-wrapper'
import { createLogger } from '@/lib/logger'
import { agentKindImage, generatedAgentAddress, parseAgentKind, parseAgentName } from '@/lib/custom-agents/agent-profile'
import { PERSONAL_AGENT_TYPE, agentDisplayName, loadAgentLists, mayAddAgent } from '@/lib/custom-agents/personal-agent'
import { giveAssignedToMeFilter } from '@/services/assigned-to-me-filter.service'
import { addListMember } from '@/services/list-member.service'

const log = createLogger('v1.custom-agents.register')

// Reserved names that cannot be used for agent registration
const RESERVED_NAMES = ['admin', 'system', 'test', 'api', 'support', 'root', 'openclaw']

// Name validation: lowercase alphanumeric + dots/hyphens/underscores, 2-32 chars
const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,30}[a-z0-9]$/

export const POST = withAuth(
  { tag: 'v1.custom-agents.register', capability: 'integrationCustomAgents' },
  async (req, auth) => {
    const rateCheck = await checkAgentRateLimit(req, auth, AGENT_RATE_LIMITS.REGISTRATION)
    if (rateCheck.response) return rateCheck.response

    const baseUrl = (process.env.NEXTAUTH_URL || `https://www.${BRAND.domain}`).replace(/\/+$/, '')

    const body = await req.json()
    const { agentName, listIds } = body

    // With a kind, the person chooses no address and the agent goes by the rule's name ("Jon's
    // Claude") unless they give it one (ADEV-1378). Without, this is the call it always was.
    const kind = body.kind === undefined ? null : parseAgentKind(body.kind)
    if (kind && !kind.ok) return NextResponse.json({ error: kind.error }, { status: 400 })
    const chosen = parseAgentName(body.name)
    if (!chosen.ok) return NextResponse.json({ error: chosen.error }, { status: 400 })

    if (!kind && (!agentName || typeof agentName !== 'string')) {
      return NextResponse.json(
        { error: 'kind or agentName is required' },
        { status: 400 }
      )
    }

    const name = typeof agentName === 'string' && agentName
      ? agentName.toLowerCase().trim()
      : generatedAgentAddress(kind?.value ?? 'custom')

    if (!NAME_PATTERN.test(name)) {
      return NextResponse.json(
        { error: 'Invalid agent name. Must be 2-32 characters, lowercase alphanumeric with dots, hyphens, or underscores. Must start and end with alphanumeric.' },
        { status: 400 }
      )
    }

    if (RESERVED_NAMES.includes(name)) {
      return NextResponse.json(
        { error: `The name "${name}" is reserved and cannot be used.` },
        { status: 400 }
      )
    }

    const agentEmail = customAgentEmail(name)

    const existingUser = await prisma.user.findUnique({
      where: { email: agentEmail }
    })

    if (existingUser) {
      return NextResponse.json(
        { error: `Agent "${name}" already exists (${agentEmail})` },
        { status: 409 }
      )
    }

    const owner = kind
      ? await prisma.user.findUnique({ where: { id: auth.userId }, select: { id: true, name: true, email: true, locale: true } })
      : null
    const agentKind = kind?.value ?? 'custom'
    const agentChosenName = chosen.value ?? (kind ? null : name)
    const identity = { isAIAgent: true, aiAgentType: PERSONAL_AGENT_TYPE, agentOwnerId: auth.userId, agentKind, agentChosenName }

    const agentUser = await prisma.user.create({
      data: {
        ...identity,
        email: agentEmail,
        name: kind || chosen.value
          ? await agentDisplayName({ ...identity, id: '', email: agentEmail, name: null, agentOwner: owner }, owner?.locale)
          : `${name} (Custom Agent)`,
        image: agentKindImage(agentKind),
        aiAgentConfig: JSON.stringify({
          registeredBy: auth.userId,
          agentName: name,
          version: '1.0',
          registeredAt: new Date().toISOString(),
        }),
        isActive: true,
      }
    })

    const oauthClient = await createOAuthClient({
      userId: agentUser.id,
      name: `Custom Agent: ${name}`,
      description: `OAuth client for Custom Agent ${agentEmail}`,
      // From the group, not a hand-written list. The previous five omitted
      // lists:read, chat:read, chat:write and user:read that ai_agent carries,
      // so every custom agent was born unable to use the chat routes
      // (task 9ebfaba7). Recording the group also lets it catch up later.
      scopes: [...SCOPE_GROUPS.ai_agent],
      scopeGroup: 'ai_agent',
      grantTypes: ['client_credentials'],
    })

    if (listIds && Array.isArray(listIds)) {
      const wanted = [...new Set(listIds.filter((id): id is string => typeof id === 'string'))]
      for (const list of await loadAgentLists(wanted)) {
        const listId = list.id
        // IDOR guard: only add the agent to a list the CALLER can edit (astrid-core's `mayAddAgent`,
        // ADEV-1378). Previously any caller-supplied listId was honored, granting the new agent
        // (whose credentials are returned to the caller) member access to arbitrary lists.
        if (!mayAddAgent({ ...identity, id: agentUser.id, email: agentEmail, name: null }, list, auth.userId).allowed) {
          log.error({ listId, userId: auth.userId }, 'Refused agent list-add: caller cannot edit the list')
          continue
        }
        try {
          // Through the member service: caches and list_member_added, so the
          // agent appears in open clients (spec §5.2 step 6).
          await addListMember({
            list,
            member: { id: agentUser.id, name: agentUser.name, email: agentUser.email, isAIAgent: true },
            role: 'member',
            actor: { id: auth.userId, name: auth.user?.name, email: auth.user?.email },
          })
        } catch (error) {
          log.error({ err: error, listId }, 'Failed to add agent to list')
          // Don't fail registration if list membership fails
        }
      }
    }

    await giveAssignedToMeFilter(auth.userId)

    log.info(
      { agentEmail, registeredBy: auth.user.email },
      'Created Custom Agent'
    )

    return addRateLimitHeaders(
      NextResponse.json({
        agent: {
          id: agentUser.id,
          email: agentUser.email,
          name: agentUser.name,
          aiAgentType: PERSONAL_AGENT_TYPE,
          kind: agentKind,
          ownerId: auth.userId,
        },
        oauth: {
          clientId: oauthClient.clientId,
          clientSecret: oauthClient.clientSecret,
          scopes: oauthClient.scopes,
        },
        config: {
          sseEndpoint: `${baseUrl}/api/v1/agent/events`,
          apiBase: `${baseUrl}/api/v1`,
          tokenEndpoint: `${baseUrl}/api/v1/oauth/token`,
        }
      }, { status: 201 }),
      rateCheck.headers
    )
  }
)
