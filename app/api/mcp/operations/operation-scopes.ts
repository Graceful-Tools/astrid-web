/**
 * The OAuth scope each /api/mcp/operations operation needs (ADEV-1627).
 *
 * Each is what the operation's /api/v1 route asks for, so a token can do the same
 * things here as there. That includes v1's choices that read oddly: deleting a
 * list and changing its members ask for `lists:write`.
 */

import { hasRequiredScopes, type OAuthScope } from '@/lib/oauth/oauth-scopes'
import { LIST_CONFIGURE_ROUTE_SCOPES, listConfigureViolation } from '@/lib/list-configure-scope'

/**
 * Repository contents and deployments have no v1 route, and no scope tells the
 * person approving an app that it could reach them. Only full access does, which
 * sessions and unscoped access tokens have and an app cannot be granted.
 */
const FULL_ACCESS_ONLY: OAuthScope = '*'

/** A Map, so that `toString` and the like are not operations. */
export const OPERATION_SCOPES: ReadonlyMap<string, OAuthScope> = new Map<string, OAuthScope>([
  ['get_shared_lists', 'lists:read'],
  ['get_public_lists', 'lists:read'],
  ['copy_list', 'lists:write'],
  ['create_list', 'lists:write'],
  ['update_list', 'lists:write'],
  ['delete_list', 'lists:write'],

  ['get_list_tasks', 'tasks:read'],
  ['get_user_tasks', 'tasks:read'],
  ['get_task_details', 'tasks:read'],
  ['create_task', 'tasks:write'],
  ['update_task', 'tasks:write'],
  ['delete_task', 'tasks:delete'],
  ['add_task_attachment', 'attachments:write'],

  ['get_list_members', 'lists:read'],
  ['add_list_member', 'lists:write'],
  ['update_list_member', 'lists:write'],
  ['remove_list_member', 'lists:write'],

  ['get_task_comments', 'comments:read'],
  ['add_comment', 'comments:write'],
  ['delete_comment', 'comments:delete'],

  ['get_user_settings', 'user:read'],
  ['update_user_settings', 'user:write'],

  ['get_repository_file', FULL_ACCESS_ONLY],
  ['list_repository_files', FULL_ACCESS_ONLY],
  ['create_branch', FULL_ACCESS_ONLY],
  ['commit_changes', FULL_ACCESS_ONLY],
  ['create_pull_request', FULL_ACCESS_ONLY],
  ['merge_pull_request', FULL_ACCESS_ONLY],
  ['add_pull_request_comment', FULL_ACCESS_ONLY],
  ['get_pull_request_comments', FULL_ACCESS_ONLY],
  ['get_repository_info', FULL_ACCESS_ONLY],

  ['deploy_to_staging', FULL_ACCESS_ONLY],
  ['get_deployment_status', FULL_ACCESS_ONLY],
  ['get_deployment_logs', FULL_ACCESS_ONLY],
  ['get_deployment_errors', FULL_ACCESS_ONLY],
  ['list_deployments', FULL_ACCESS_ONLY],
])

/** The two operations whose v1 routes also accept `lists:configure`, and the body it limits. */
const CONFIGURE_BODY: ReadonlyMap<string, 'list' | 'listUpdate'> = new Map([
  ['create_list', 'list'],
  ['update_list', 'listUpdate'],
])

/** Why these scopes may not run this operation, or null when they may. */
export function operationScopeViolation(
  grantedScopes: string[],
  operation: string,
  args: Record<string, unknown>,
): string | null {
  const bodyKey = CONFIGURE_BODY.get(operation)
  if (bodyKey && LIST_CONFIGURE_ROUTE_SCOPES.some(scope => hasRequiredScopes(grantedScopes, [scope]))) {
    return listConfigureViolation(grantedScopes, args[bodyKey] ?? {})
  }

  // An operation nobody gave a scope is refused, not allowed.
  const needed = OPERATION_SCOPES.get(operation) ?? FULL_ACCESS_ONLY
  if (hasRequiredScopes(grantedScopes, [needed])) return null
  return needed === FULL_ACCESS_ONLY
    ? `Operation "${operation}" is not available to OAuth tokens`
    : `Missing required scopes: ${needed}`
}
