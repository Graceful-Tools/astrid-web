/**
 * MCP Operations API Route
 *
 * This is the main entry point for MCP (Model Context Protocol) operations.
 * All operation logic has been extracted to handler modules in ./handlers/
 */

import { BRAND } from '@/lib/brand/config'
import { capabilityGate } from '@/lib/brand/capabilities'
import { type NextRequest, NextResponse } from "next/server"
import { RATE_LIMITS, withRateLimitAsync } from "@/lib/rate-limiter"
import { authenticateAPI, getDeprecationWarning, UnauthorizedError, type AuthContext } from "@/lib/api-auth-middleware"
import { isAdmin } from '@/lib/admin-auth'
import { AgentAuthorError } from '@/lib/ai-agent-author'
import { resolveTaskIdOrIdentifier } from '@/lib/task-identifier'
import { createLogger } from '@/lib/logger'
import { ListImageClaimError } from '@/lib/images/update-list-image'
import { hideProjectAddresses } from '@/lib/project-addresses'
import { mcpAuthChallenge } from '@/lib/server/mcp-http-utils'

/** Raised when an operation is real but this caller may not run it. */
class ForbiddenOperationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ForbiddenOperationError'
  }
}

const log = createLogger('mcp.operations')

// Import all handlers from the handlers barrel export
import {
  // Shared utilities
  redactArgsForLogging,

  // Task operations
  getListTasks,
  getUserTasks,
  createTask,
  updateTask,
  deleteTask,
  getTaskDetails,
  addTaskAttachment,

  // List operations
  getSharedLists,
  getPublicLists,
  copyPublicList,
  createList,
  updateList,
  deleteList,

  // Member operations
  getListMembers,
  addListMember,
  updateListMember,
  removeListMember,

  // Comment operations
  addComment,
  getTaskComments,
  deleteComment,

  // GitHub operations
  getRepositoryFile,
  listRepositoryFiles,
  createBranch,
  commitChanges,
  createPullRequest,
  mergePullRequest,
  addPullRequestComment,
  getPullRequestComments,
  getRepositoryInfo,

  // Deployment operations
  deployToStaging,
  getDeploymentStatus,
  getDeploymentLogs,
  getDeploymentErrors,
  listDeployments,

  // User operations
  getUserSettings,
  updateUserSettings
} from './handlers'
import { operationScopeViolation } from './operation-scopes'
import { parseOperationArgs } from './operation-args'
import { createSafeErrorResponse } from '@/lib/logging/error-sanitizer'

/**
 * Process an MCP request with authentication and error handling
 */
async function processMCPRequest(request: NextRequest, operation: unknown, incomingArgs: any) {
  if (!operation || typeof operation !== "string") {
    return NextResponse.json({ error: "Missing operation" }, { status: 400 })
  }

  let args = incomingArgs
  if (!args || typeof args !== "object") {
    args = {}
  }

  try {
    // iOS backward compatibility: Extract token from request body if present
    // iOS app sends token as args.accessToken instead of in headers. A blank one
    // counts as none, as it does in resolveMCPActor.
    const legacyToken = typeof args.accessToken === 'string' && args.accessToken.trim() !== ''
      ? args.accessToken
      : undefined

    // Use new unified authentication middleware
    // Supports OAuth tokens, session cookies, and legacy MCP tokens (including body tokens)
    const auth = await authenticateAPI(request, legacyToken)

    // An OAuth token is held to its scopes, as on /api/v1 (ADEV-1627). The
    // operation also runs as the identity whose scopes were checked: a handler
    // given an access token from the body would act as that token's owner instead.
    if (auth.source === 'oauth') {
      const violation = operationScopeViolation(auth.scopes, operation, args)
      if (violation) throw new ForbiddenOperationError(violation)
      args = { ...args, accessToken: undefined }
    }

    // An access token held to its own scopes (AWTD-1567) is sent to /api/v1 or
    // /mcp, which gate every call by scope.
    if (auth.scopeEnforced) {
      return NextResponse.json(
        { error: 'A scoped access token cannot use /api/mcp/operations; call /api/v1 or /mcp, which check its scopes', tokenScopes: auth.scopes },
        { status: 403 }
      )
    }

    // These values go into queries, so nothing reads them unchecked (ADEV-1650).
    const checked = parseOperationArgs(operation, args)
    if ('error' in checked) {
      return NextResponse.json({ error: checked.error }, { status: 400 })
    }
    args = checked.args

    const result = await hideProjectAddresses(
      auth.userId,
      await executeMCPOperation(operation, args, auth),
      typeof args.taskId === 'string' ? { taskId: args.taskId } : undefined,
    )
    log.info({
      operation,
      authSource: auth.source,
      ok: true
    }, '[MCP API] Operation result:')

    // Add deprecation warning header if using legacy auth
    const deprecationWarning = getDeprecationWarning(auth)
    const headers: Record<string, string> = {}
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
      headers['X-Migration-Guide'] = `https://${BRAND.domain}/docs/api-migration`
    }

    return NextResponse.json(result, { headers })
  } catch (error) {
    if (error instanceof ForbiddenOperationError) {
      return NextResponse.json({ error: error.message }, { status: 403 })
    }
    if (error instanceof AgentAuthorError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    if (error instanceof UnauthorizedError) {
      return NextResponse.json(
        { error: error.message },
        {
          status: 401,
          headers: {
            "WWW-Authenticate": mcpAuthChallenge(new URL(request.url).origin, true)
          }
        }
      )
    }
    throw error
  }
}

/**
 * POST handler for MCP operations
 */
export async function POST(request: NextRequest) {
  const blocked = capabilityGate('integrationMcp')
  if (blocked) return blocked

  // Apply rate limiting for MCP operations
  const rateLimitCheck = await withRateLimitAsync(RATE_LIMITS.MCP_OPERATIONS)(request)

  if (!rateLimitCheck.allowed) {
    log.info('[MCP] Operations rate limited')
    return NextResponse.json(
      rateLimitCheck.error,
      {
        status: 429,
        headers: rateLimitCheck.headers
      }
    )
  }

  try {
    const body = await request.json().catch(() => ({}))
    const { operation, args } = body || {}
    return await processMCPRequest(request, operation, args)
  } catch (error) {
    log.error({ err: error }, "Error executing MCP operation:")
    // The 409 message is a curated domain message; anything else is internal.
    if (error instanceof ListImageClaimError) {
      return NextResponse.json({ error: error.message }, { status: 409 })
    }
    return NextResponse.json(createSafeErrorResponse(error), { status: 500 })
  }
}

/**
 * GET handler for MCP operations (query string based)
 */
export async function GET(request: NextRequest) {
  const blocked = capabilityGate('integrationMcp')
  if (blocked) return blocked

  const rateLimitCheck = await withRateLimitAsync(RATE_LIMITS.MCP_OPERATIONS)(request)

  if (!rateLimitCheck.allowed) {
    log.info('[MCP] Operations rate limited (GET)')
    return NextResponse.json(
      rateLimitCheck.error,
      {
        status: 429,
        headers: rateLimitCheck.headers
      }
    )
  }

  try {
    const url = new URL(request.url)
    const operation = url.searchParams.get("operation")
    const argsParam = url.searchParams.get("args")

    // A bearer credential in a URL lands in access logs, browser history and
    // Referer headers. Nothing in this repo ever sent one this way
    // (task 06e176be).
    if (url.searchParams.has("accessToken")) {
      return NextResponse.json(
        { error: "accessToken must be sent in the Authorization header or the request body, not the query string" },
        { status: 400 },
      )
    }

    if (operation && !READ_ONLY_OPERATIONS.has(operation)) {
      return NextResponse.json(
        { error: `Operation "${operation}" changes state and must be sent as POST.` },
        { status: 405, headers: { Allow: "POST" } },
      )
    }
    let args: Record<string, any> | undefined

    if (argsParam) {
      try {
        args = JSON.parse(argsParam)
      } catch {
        return NextResponse.json({ error: "Invalid args JSON" }, { status: 400 })
      }
    }

    args = args && typeof args === "object" ? { ...args } : {}

    for (const [key, value] of url.searchParams.entries()) {
      if (["operation", "args", "accessToken"].includes(key)) {
        continue
      }
      if (args[key] === undefined) {
        args[key] = value
      }
    }

    return await processMCPRequest(request, operation, args)
  } catch (error) {
    log.error({ err: error }, "Error executing MCP operation:")
    return NextResponse.json(createSafeErrorResponse(error), { status: 500 })
  }
}

/**
 * Operations that run on the OPERATOR's credentials rather than the caller's.
 *
 * These construct a VercelClient, which uses the deployment-wide VERCEL_TOKEN.
 * The repository, branch and deployment id all come from the request, so before
 * this gate any user of the product could deploy the operator's Vercel projects
 * and read their build logs — which routinely name environment variables and
 * carry secrets (task a6760e6a).
 *
 * Nothing in the repo calls them and they are not advertised in the MCP tool
 * definitions; they are reachable only through this endpoint.
 */
const OPERATOR_CREDENTIAL_OPERATIONS = new Set([
  'deploy_to_staging',
  'get_deployment_status',
  'get_deployment_logs',
  'get_deployment_errors',
  'list_deployments',
])

/**
 * Operations that only read. Everything else changes state.
 *
 * The GET handler dispatches the same switch as POST, and authenticateAPI
 * accepts the session cookie — which SameSite=Lax still sends on a top-level
 * navigation. So `window.location = '/api/mcp/operations?operation=delete_list
 * &listId=…'` from any site was a working CSRF against a signed-in user, for
 * delete_list, delete_task, remove_list_member, commit_changes,
 * merge_pull_request and update_user_settings among others (task 06e176be).
 *
 * Listed as an allow-list rather than a deny-list: a new mutating operation
 * that nobody remembers to classify must be refused over GET, not permitted.
 *
 * The four deployment reads appear here AND in the operator set above. Being
 * read-only lets them through the GET gate; being operator-credentialed still
 * requires a platform admin. Both rules apply.
 */
const READ_ONLY_OPERATIONS = new Set([
  'get_shared_lists',
  'get_public_lists',
  'get_list_tasks',
  'get_user_tasks',
  'get_task_details',
  'get_list_members',
  'get_task_comments',
  'get_repository_file',
  'list_repository_files',
  'get_pull_request_comments',
  'get_repository_info',
  'get_deployment_status',
  'get_deployment_logs',
  'get_deployment_errors',
  'list_deployments',
  'get_user_settings',
])

/**
 * Execute an MCP operation by routing to the appropriate handler
 */
async function executeMCPOperation(operation: string, args: any, auth: AuthContext) {
  const { userId } = auth
  if (OPERATOR_CREDENTIAL_OPERATIONS.has(operation) && !(await isAdmin(userId))) {
    throw new ForbiddenOperationError(
      `Operation "${operation}" runs on this deployment's own credentials and is restricted to platform admins.`,
    )
  }

  // Every task-id argument accepts an identifier (AWTD-1007) as well as a
  // uuid (AWTD-1016). Resolved once here so no handler open-codes it; an
  // identifier that matches nothing is left as typed and fails each handler's
  // own not-found check, the same answer a hidden task gets.
  if (typeof args?.taskId === 'string') {
    args.taskId = (await resolveTaskIdOrIdentifier(args.taskId)) ?? args.taskId
  }
  if (typeof args?.taskUpdate?.taskId === 'string') {
    args.taskUpdate.taskId =
      (await resolveTaskIdOrIdentifier(args.taskUpdate.taskId)) ?? args.taskUpdate.taskId
  }

  switch (operation) {
    // List operations
    case 'get_shared_lists':
      return await getSharedLists(args.accessToken, userId)

    case 'get_public_lists':
      return await getPublicLists(args.accessToken, args.limit, args.sortBy, userId)

    case 'copy_list':
      return await copyPublicList(args.accessToken, args.listId, args.includeTasks, userId)

    case 'create_list':
      return await createList(args.accessToken, args.list, userId)

    case 'update_list':
      return await updateList(args.accessToken, args.listId, args.listUpdate, userId)

    case 'delete_list':
      return await deleteList(args.accessToken, args.listId, userId)

    // Task operations
    case 'get_list_tasks':
      return await getListTasks(args.accessToken, args.listId, userId, args.includeCompleted)

    case 'get_user_tasks':
      return await getUserTasks(args.accessToken, userId, args.includeCompleted)

    case 'create_task':
      log.info({ args: redactArgsForLogging(args) }, '[MCP API] create_task args')
      // Handle both single listId and lists array formats
      const listIds = args.lists || (args.listId ? [args.listId] : [])
      log.info({ listIds }, '[MCP API] Extracted listIds:')
      // Allow empty listIds - tasks without lists are valid
      return await createTask(args.accessToken, listIds, args.task, userId)

    case 'update_task':
      return await updateTask(args.accessToken, args.taskUpdate.taskId, args.taskUpdate, userId)

    case 'get_task_details':
      return await getTaskDetails(args.accessToken, args.taskId, userId)

    case 'delete_task':
      return await deleteTask(args.accessToken, args.taskId, userId)

    case 'add_task_attachment':
      return await addTaskAttachment(args.accessToken, args.taskId, args.attachment, userId)

    // Member operations
    case 'get_list_members':
      return await getListMembers(args.accessToken, args.listId, userId)

    case 'add_list_member':
      return await addListMember(args.accessToken, args.listId, args.email, args.role, userId)

    case 'update_list_member':
      return await updateListMember(args.accessToken, args.listId, args.memberId, args.role, userId)

    case 'remove_list_member':
      return await removeListMember(args.accessToken, args.listId, args.memberId, args.email, args.isInvitation, userId)

    // Comment operations
    case 'add_comment':
      return await addComment(args.accessToken, args.taskId, args.comment, auth, args.aiAgentId)

    case 'get_task_comments':
      return await getTaskComments(args.accessToken, args.taskId, userId)

    case 'delete_comment':
      return await deleteComment(args.accessToken, args.commentId, userId)

    // GitHub operations
    case 'get_repository_file':
      return await getRepositoryFile(args.accessToken, args.repository, args.path, args.ref, userId)

    case 'list_repository_files':
      return await listRepositoryFiles(args.accessToken, args.repository, args.path, args.ref, userId)

    case 'create_branch':
      return await createBranch(args.accessToken, args.repository, args.baseBranch, args.newBranch, userId)

    case 'commit_changes':
      return await commitChanges(args.accessToken, args.repository, args.branch, args.changes, args.commitMessage, userId)

    case 'create_pull_request':
      return await createPullRequest(args.accessToken, args.repository, args.headBranch, args.baseBranch, args.title, args.body, userId)

    case 'merge_pull_request':
      return await mergePullRequest(args.accessToken, args.repository, args.prNumber, args.mergeMethod, userId)

    case 'add_pull_request_comment':
      return await addPullRequestComment(args.accessToken, args.repository, args.prNumber, args.comment, userId)

    case 'get_pull_request_comments':
      return await getPullRequestComments(args.accessToken, args.repository, args.prNumber, userId)

    case 'get_repository_info':
      return await getRepositoryInfo(args.accessToken, args.repository, userId)

    // Vercel deployment operations
    case 'deploy_to_staging':
      return await deployToStaging(args.accessToken, args.repository, args.branch, args.commitSha, userId)

    case 'get_deployment_status':
      return await getDeploymentStatus(args.accessToken, args.deploymentId, userId)

    case 'get_deployment_logs':
      return await getDeploymentLogs(args.accessToken, args.deploymentId, userId)

    case 'get_deployment_errors':
      return await getDeploymentErrors(args.accessToken, args.deploymentId, userId)

    case 'list_deployments':
      return await listDeployments(args.accessToken, args.repository, args.branch, args.limit, userId)

    // User settings operations
    case 'get_user_settings':
      return await getUserSettings(args.accessToken, userId)

    case 'update_user_settings':
      return await updateUserSettings(args.accessToken, args.settings, userId)

    default:
      throw new Error(`Unknown operation: ${operation}`)
  }
}
