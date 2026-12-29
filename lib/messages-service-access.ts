/**
 * What the tokens of the approved Messages service may reach (ADEV-1377). Pure.
 *
 * Two tokens, both held to a list of routes here as well as to their scopes. Some
 * routes ask for no scope at all, such as minting an OAuth client, and a scope alone
 * would let a short-lived token leave a lasting one behind.
 *
 *  - The service's own token works on its own routes only.
 *  - A message token acts for the person who asked, on the routes below only. A route
 *    that is not listed is refused, so a new route starts out closed.
 */

import type { OAuthScope } from '@/lib/oauth/oauth-scopes'

/** The approved service's own scope. It never reaches a person's data. */
export const MESSAGES_SERVICE_SCOPE = 'messages:answer' satisfies OAuthScope

export const MESSAGE_TOKEN_PREFIX = 'astrid_msg_'

/** No delete, no members, no settings, and no chat:write: the one reply goes through the claim. */
export const MESSAGE_TOKEN_SCOPES: readonly OAuthScope[] = [
  'tasks:read',
  'tasks:write',
  'lists:read',
  'projects:read',
  'comments:read',
  'comments:write',
  'chat:read',
]

const ROUTES: ReadonlyArray<readonly [methods: readonly string[], path: RegExp]> = [
  [['GET', 'POST'], /^\/api\/v1\/tasks$/],
  // `copy` is a route of its own, not a task's id.
  [['GET', 'PUT'], /^\/api\/v1\/tasks\/(?!copy$)[^/]+$/],
  [['GET', 'POST'], /^\/api\/v1\/tasks\/[^/]+\/comments$/],
  [['GET'], /^\/api\/v1\/lists$/],
  [['GET'], /^\/api\/v1\/lists\/[^/]+$/],
  [['GET'], /^\/api\/v1\/projects$/],
  [['GET'], /^\/api\/v1\/search$/],
  [['GET'], /^\/api\/v1\/users\/me\/open-tasks$/],
]

/** `channelId` is the conversation the message is in, the only one its token may read. */
export function messageTokenAllows(method: string, pathname: string, channelId: string): boolean {
  if (method === 'GET' && pathname === `/api/v1/chat/channels/${channelId}/messages`) return true
  return ROUTES.some(([methods, path]) => methods.includes(method) && path.test(pathname))
}

export function isMessagesServicePath(pathname: string): boolean {
  return pathname === '/api/v1/chat/service' || pathname.startsWith('/api/v1/chat/service/')
}
