/**
 * Unified API Authentication Middleware
 *
 * Supports multiple authentication methods:
 * 1. OAuth tokens (preferred, new standard)
 * 2. Session cookies (web users)
 * 3. Legacy MCP tokens (deprecated, backward compatibility)
 */

import { BRAND } from '@/lib/brand/config'
import { type NextRequest } from 'next/server'
import { extractOAuthToken, extractMCPToken } from '@/lib/api-token-headers'
import { mcpTokenLookup } from "@/lib/mcp-token"
import { getServerSession } from 'next-auth'
import { authConfig } from '@/lib/auth-config'
import { prisma } from '@/lib/prisma'
import { sessionFromCookieValue } from '@/lib/auth/session-cookie'
import {
  isMessagesServicePath,
  MESSAGE_TOKEN_PREFIX,
  MESSAGES_SERVICE_SCOPE,
  messageTokenAllows,
} from '@/lib/messages-service-access'
import { validateAccessToken } from './oauth/oauth-token-manager'
import { hasRequiredScopes, SCOPE_GROUPS } from './oauth/oauth-scopes'
import { createLogger } from '@/lib/logger'
import { ensureAgentUser } from '@/lib/ai/ensure-agent-user'
import { agentEmail } from '@/lib/brand/agent-emails'
import { normalizeStoredAgentMailbox } from './oauth/agent-consent'
import { listTasksByIdWhere, listVisibilityWhere } from '@/lib/list-permissions'
import { getVisiblePublicWhere } from '@/lib/public-list-org-access'
import { explicitTokenScopes, tokenScopeEnforced } from '@/lib/token-scope-enforcement'

const log = createLogger('api-auth-middleware')


export type AuthSource = 'oauth' | 'session' | 'legacy_mcp'

export interface AuthContext {
  userId: string
  source: AuthSource
  scopes: string[]
  /**
   * For an access token (MCPToken row): the scopes its permissions map to,
   * which is what enforcement WILL use. `scopes` stays '*' until then; the
   * wrapper logs every call the shadow would refuse (accessTokenShadowScopes).
   */
  shadowScopes?: string[]
  /**
   * True when `scopes` is an access token's own explicit scope list rather
   * than '*': the token was minted with a scope and ASTRID_TOKEN_SCOPE_ENFORCEMENT
   * applies to its owner (AWTD-1567, lib/token-scope-enforcement.ts).
   */
  scopeEnforced?: boolean
  /** MCPToken row id (access tokens only); hash-labels shadow telemetry and is never logged raw. */
  tokenId?: string
  clientId?: string
  /**
   * A message token (ADEV-1377): `userId` is the person who asked and `agentUser` only
   * signs. Access is always decided for `userId`, never for the assistant.
   */
  actsForMessage?: true
  isAIAgent: boolean
  user: {
    id: string
    email: string
    name: string | null
    isAIAgent: boolean
  }
  agentUser?: {
    id: string
    email: string
    name: string | null
    isAIAgent: boolean
  } | null
}

export class UnauthorizedError extends Error {
  constructor(message = 'Unauthorized') {
    super(message)
    this.name = 'UnauthorizedError'
  }
}

export class ForbiddenError extends Error {
  constructor(message = 'Forbidden - Insufficient permissions') {
    super(message)
    this.name = 'ForbiddenError'
  }
}

// The header sniffs live in lib/api-token-headers.ts so analytics can read them without this
// module's auth stack (ADEV-936). Re-exported: routes already import it from here.
export { hasApiTokenCredential } from '@/lib/api-token-headers'

/**
 * What an access token's read/write permissions mean as OAuth scopes.
 *
 * Access tokens (the MCPToken table) predate scopes and are granted '*'. The
 * mapping is the narrowing they will get: read-only tokens the `readonly`
 * group, read+write tokens the `ai_agent` group — the same grant a Custom
 * Agent or a preset client receives. Reported as `shadowScopes` first and
 * enforced later, once the shadow log has been quiet for a deploy cycle:
 * the scheduled fixall loop runs on one of these
 * (scripts/rotate-fixall-mcp-token.ts), and a guess would 403 it in
 * production.
 */
export function accessTokenShadowScopes(permissions: readonly string[]): string[] {
  const group = permissions.includes('write') || permissions.includes('admin')
    ? SCOPE_GROUPS.ai_agent
    : SCOPE_GROUPS.readonly
  return [...group]
}

/** How often an access token's lastUsedAt is written (ADEV-403). */
const MCP_LAST_USED_WRITE_INTERVAL_MS = 5 * 60 * 1000

/**
 * Validate an access token (MCPToken row)
 */
async function validateMCPToken(token: string): Promise<{
  tokenId: string
  userId: string
  permissions: string[]
  /** Scopes the token was minted with (AWTD-1567); null for an unscoped token. */
  explicitScopes: string[] | null
  user: {
    id: string
    email: string
    name: string | null
    isAIAgent: boolean
  }
  agentUser: {
    id: string
    email: string
    name: string | null
    isAIAgent: boolean
  } | null
} | null> {
  const mcpToken = await prisma.mCPToken.findFirst({
    where: {
      token: { in: mcpTokenLookup(token) },
      isActive: true,
      OR: [
        { expiresAt: null },
        { expiresAt: { gt: new Date() } },
      ],
    },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          name: true,
          isAIAgent: true,
        },
      },
      agentUser: {
        select: {
          id: true,
          email: true,
          name: true,
          isAIAgent: true,
        },
      },
    },
  })

  if (!mcpToken) {
    return null
  }

  // Tokens issued before agentUserId was backfilled carry only the mailbox.
  let agentUser = mcpToken.agentUser
  const boundMailbox = agentUser ? undefined : normalizeStoredAgentMailbox(mcpToken.agentMailbox)
  if (boundMailbox) {
    const ensured = await ensureAgentUser(agentEmail(boundMailbox))
    if (ensured?.email) {
      agentUser = {
        id: ensured.id,
        email: ensured.email,
        name: ensured.name,
        isAIAgent: true,
      }
      await prisma.mCPToken.update({
        where: { id: mcpToken.id },
        data: { agentUserId: ensured.id },
      })
    }
  }

  // Last-used telemetry (ADEV-403), at most once per token per interval. The row
  // is already loaded, so the throttle is stateless and holds across instances.
  const lastUsed = mcpToken.lastUsedAt?.getTime()
  if (lastUsed === undefined || Date.now() - lastUsed >= MCP_LAST_USED_WRITE_INTERVAL_MS) {
    await prisma.mCPToken.update({
      where: { id: mcpToken.id },
      data: { lastUsedAt: new Date() },
    }).catch(() => {
      // Ignore errors - this is just telemetry
    })
  }

  return {
    tokenId: mcpToken.id,
    userId: mcpToken.userId,
    permissions: mcpToken.permissions ?? [],
    explicitScopes: explicitTokenScopes(mcpToken.scope),
    user: mcpToken.user,
    agentUser,
  }
}

/** Who an access token (MCPToken row) authenticates as, or null when it is not a live one. */
async function accessTokenAuth(token: string): Promise<AuthContext | null> {
  const validated = await validateMCPToken(token)
  if (!validated) return null

  // An unscoped token (every token minted before AWTD-1567) keeps '*' and is
  // shadowed by its permissions' mapping. A token minted with an explicit
  // scope is held to it once the flag covers its owner; until then its own
  // scopes are the shadow, so the would-deny log measures exactly what
  // enforcing it would refuse.
  const explicit = validated.explicitScopes
  const enforced = !!explicit && tokenScopeEnforced(validated.userId)
  return {
    userId: validated.userId,
    source: 'legacy_mcp',
    scopes: enforced ? [...explicit] : ['*'],
    shadowScopes: explicit ? [...explicit] : accessTokenShadowScopes(validated.permissions),
    ...(enforced ? { scopeEnforced: true } : {}),
    tokenId: validated.tokenId,
    isAIAgent: validated.user.isAIAgent,
    user: validated.user,
    agentUser: validated.agentUser,
  }
}

/**
 * Main authentication function
 * Tries multiple authentication methods in priority order
 *
 * @param req - The NextRequest object
 * @param legacyTokenFromBody - Access token from the request body, if one was sent. Its caller
 *   runs the operation as that token's owner, so it is the credential checked, ahead of a session
 *   or a header access token, and nothing stands in for one that is not valid (ADEV-1634).
 */
export async function authenticateAPI(
  req: NextRequest,
  legacyTokenFromBody?: string,
  options: { tokenOnly?: boolean } = {},
): Promise<AuthContext> {
  // Priority 1: OAuth token (new standard)
  const oauthToken = extractOAuthToken(req)
  if (oauthToken?.startsWith(MESSAGE_TOKEN_PREFIX)) {
    // Acts for the person whose message the approved service is answering, only
    // while it holds that claim (ADEV-1377). Never falls through to a session.
    const { authenticateMessageToken } = await import('@/lib/messages-service')
    const messageAuth = await authenticateMessageToken(oauthToken)
    if (!messageAuth) throw new UnauthorizedError('No valid authentication found')
    if (!messageTokenAllows(req.method, new URL(req.url).pathname, messageAuth.channelId)) {
      throw new ForbiddenError('This token cannot be used here')
    }
    return messageAuth.auth
  }
  if (oauthToken) {
    const validated = await validateAccessToken(oauthToken, { allowMessagesService: true })
    if (validated) {
      if (validated.scopes?.includes(MESSAGES_SERVICE_SCOPE) && !isMessagesServicePath(new URL(req.url).pathname)) {
        throw new ForbiddenError('This token only answers Messages')
      }
      return {
        userId: validated.userId,
        source: 'oauth',
        scopes: validated.scopes,
        clientId: validated.clientId,
        isAIAgent: validated.user.isAIAgent,
        user: validated.user,
        agentUser: validated.agentUser,
      }
    }
  }

  if (legacyTokenFromBody) {
    const auth = await accessTokenAuth(legacyTokenFromBody)
    if (!auth) throw new UnauthorizedError('No valid authentication found')
    return auth
  }

  // Priority 2: Session cookie (web users + iOS)
  // First try getServerSession (works for web)
  let session = options.tokenOnly ? null : await getServerSession(authConfig)

  // If no session found via getServerSession, check cookies directly (for iOS/mobile)
  if (!options.tokenOnly && !session?.user?.id && req.cookies) {
    const cookies = req.cookies
    const sessionCookie = cookies.get('next-auth.session-token') || cookies.get('__Secure-next-auth.session-token')

    if (sessionCookie) {
      // A JWT under the native routes' cookie name, or a pre-AWTD-1104
      // database session.
      const cookieSession = await sessionFromCookieValue(sessionCookie.value)
      if (cookieSession) {
        session = {
          user: { id: cookieSession.user.id, email: cookieSession.user.email, name: cookieSession.user.name },
          expires: cookieSession.expires,
        }
      }
    }
  }

  if (session?.user?.id) {
    // Fetch full user details
    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: {
        id: true,
        email: true,
        name: true,
        isAIAgent: true,
      },
    })

    if (user) {
      return {
        userId: user.id,
        source: 'session',
        scopes: ['*'], // Full access for session users
        isAIAgent: user.isAIAgent,
        user,
      }
    }
  }

  // Priority 3: Access token (MCPToken row). The source name `legacy_mcp` is
  // the wire-level value other code switches on and stays; the token itself
  // is not deprecated — it is the one long-lived static bearer the product
  // offers (the GitHub.com Copilot agent needs one), listed and revocable
  // under Settings → Agents & Connections.
  const mcpToken = extractMCPToken(req)
  if (mcpToken) {
    const auth = await accessTokenAuth(mcpToken)
    if (auth) return auth
  }

  throw new UnauthorizedError('No valid authentication found')
}

/**
 * Require specific scopes for an operation
 * @throws ForbiddenError if scopes are insufficient
 */
export function requireScopes(
  auth: AuthContext,
  requiredScopes: string[]
): void {
  if (!hasRequiredScopes(auth.scopes, requiredScopes)) {
    throw new ForbiddenError(
      `Missing required scopes: ${requiredScopes.join(', ')}`
    )
  }
}

/**
 * Advisory header for access-token callers: what their token will be limited
 * to. Not a deprecation — the token stays — a heads-up about the narrowing.
 */
export function getDeprecationWarning(auth: AuthContext): string | null {
  if (auth.source === 'legacy_mcp') {
    return `Access tokens will be limited to the scopes their permissions map to (${
      (auth.shadowScopes ?? []).join(' ') || 'see docs'
    }). Manage them under Settings > Agents & Connections at https://${BRAND.domain}/settings/agents-connections.`
  }
  return null
}

/**
 * Helper to check if user has access to a specific list
 */
export async function requireListAccess(
  userId: string,
  listId: string,
  requiredRole: 'owner' | 'admin' | 'member' = 'member'
): Promise<void> {
  const list = await prisma.taskList.findFirst({
    where: {
      id: listId,
      OR: [
        { ownerId: userId },
        {
          listMembers: {
            some: {
              userId,
              ...(requiredRole !== 'member' && { role: requiredRole }),
            },
          },
        },
        // Through the project (ADEV-1580): a member of it is on the list, and its owner and admins
        // are admins there. Never the list's owner.
        ...(requiredRole === 'owner' ? [] : [
          { project: { ownerId: userId } },
          { project: { members: { some: { userId, ...(requiredRole === 'admin' && { role: { in: ['owner', 'admin'] } }) } } } },
        ]),
      ],
    },
  })

  if (!list) {
    throw new ForbiddenError('Access denied to this list')
  }
}

/**
 * The three ways a user is attached to a task: creator, assignee, or someone the
 * list role lets work one of its lists. Shared by the read and write checks below
 * so the two cannot drift apart on everything except the one difference between
 * them.
 *
 * The list branch is every list `getUserRoleInList` gives a role on, minus PUBLIC
 * (the read check adds that) and minus the two that show a list without its
 * tasks (`reachesTasks`): a GitHub label, which spans boards, and a board's old
 * status list, which a guest of a sibling list sees (ADEV-1587). So: owner,
 * member, and the project's owner and members on every list of the project.
 * It was owner/member only, so a project member could open a task on a project
 * list but the API refused the edit the app offered them; Jon chose that project
 * members may edit and delete there (AWTD-1523, 2026-11-13).
 */
function taskMembershipBranches(userId: string, options: { excludeViewers?: boolean } = {}) {
  return [
    { creatorId: userId },
    { assigneeId: userId },
    {
      lists: {
        some: listVisibilityWhere(userId, {
          includePublic: false,
          reachesTasks: true,
          excludeViewers: options.excludeViewers,
        }),
      },
    },
  ]
}

/** The shared task write boundary, also used to revalidate atomic writes. */
export function taskWriteAccessWhere(userId: string) {
  // A read-only (viewer) list seat may read but not write (AWTD-1644).
  return { OR: taskMembershipBranches(userId, { excludeViewers: true }) }
}

/**
 * Helper to check if user has access to a specific task.
 *
 * This is the WRITE check — it guards PUT and DELETE. Do not add a PUBLIC-list
 * branch here: legacy's own PUT does not have one, and a stranger who can read
 * a task on a public list must not thereby be able to edit or delete it.
 * Reads use `requireTaskReadAccess`.
 */
export async function requireTaskAccess(
  userId: string,
  taskId: string
): Promise<void> {
  const task = await prisma.task.findFirst({
    where: { id: taskId, ...taskWriteAccessWhere(userId) },
  })

  if (!task) {
    throw new ForbiddenError('Access denied to this task')
  }
}

/**
 * The `where` for "tasks this user may READ" — `requireTaskReadAccess`, and
 * so `GET /api/v1/tasks/:id`. Exported for the batch existence check
 * (AWTD-1515), which must call a task missing exactly when that GET refuses it.
 */
export function taskReadAccessWhere(userId: string, publicWhere: Record<string, unknown>) {
  return {
    OR: [
      ...taskMembershipBranches(userId),
      // Any list the caller may read every task of (AWTD-1523). PUBLIC is
      // part of it, covering both public list types (copy-only and
      // collaborative), which is what legacy does. Not a GitHub label or a
      // board's old status list: seeing either does not mean seeing every
      // task carrying it (ADEV-1587). PUBLIC is the one thing this adds to
      // the branches above, and it stays READ only.
      { lists: { some: listTasksByIdWhere(userId, publicWhere) } },
    ],
  }
}

/**
 * Helper to check if a user may READ a specific task.
 *
 * Same three membership routes as `requireTaskAccess`, plus the one legacy
 * `GET /api/tasks/[id]` has always allowed: any signed-in user may read a task
 * that sits on a PUBLIC list. Without this, v1 answered 403 where legacy
 * answered 200, which blocked moving the share-code landing page — and every
 * public share link with it — off the legacy route. (Task 92e582c6.)
 */
export async function requireTaskReadAccess(
  userId: string,
  taskId: string
): Promise<void> {
  const task = await prisma.task.findFirst({
    where: { id: taskId, ...taskReadAccessWhere(userId, await getVisiblePublicWhere(userId)) },
  })

  if (!task) {
    throw new ForbiddenError('Access denied to this task')
  }
}
