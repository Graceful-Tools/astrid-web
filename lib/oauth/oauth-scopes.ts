/**
 * OAuth Scopes for Astrid API
 *
 * Defines all available OAuth scopes and scope groups for common use cases.
 * Scopes control what operations a client can perform via the API.
 */

export const OAUTH_SCOPES = {
  // Task scopes
  'tasks:read': 'Read tasks',
  'tasks:write': 'Create and update tasks',
  'tasks:delete': 'Delete tasks',

  // List scopes
  'lists:read': 'Read lists',
  'lists:write': 'Create and update lists',
  'lists:configure': 'Create lists and edit their name, instructions, default assignee and colour',
  'lists:delete': 'Delete lists',
  'lists:manage_members': 'Manage list members',

  // Project (status board) scopes
  'projects:read': 'Read projects (status boards)',
  'projects:write': 'Create and update projects (status boards), and share them: add, invite and remove people',
  'projects:delete': 'Delete projects (status boards)',

  // Comment scopes
  'comments:read': 'Read comments',
  'comments:write': 'Create comments',
  'comments:delete': 'Delete comments',

  // Chat scopes (list chat / channel messages)
  'chat:read': 'Read chat messages',
  'chat:write': 'Send chat messages',

  // The one service approved to answer Messages (ADEV-1377). A token holding it works
  // on the /api/v1/chat/service routes and nowhere else (lib/messages-service-access.ts).
  'messages:answer': 'Answer Messages for everyone, as the approved service',

  // User scopes
  'user:read': 'Read user profile and settings',
  'user:write': 'Update user settings',

  // Attachment scopes
  'attachments:read': 'Read attachments',
  'attachments:write': 'Upload attachments',
  'attachments:delete': 'Delete attachments',

  // Contacts scopes (address book)
  'contacts:read': 'Read uploaded contacts',
  'contacts:write': 'Upload and manage contacts',

  // Public list scopes
  'public:read': 'Read public lists',
  'public:write': 'Create and manage public lists',

  // SSE scopes
  'sse:connect': 'Connect to SSE event stream',

  // Special scopes
  '*': 'Full access (internal use only - granted to session-based auth)',
} as const

export type OAuthScope = keyof typeof OAUTH_SCOPES

/**
 * Predefined scope groups for common client types
 */
export const SCOPE_GROUPS = {
  /**
   * Full access for mobile apps (iOS, Android)
   * Includes all task, list, comment, and user operations
   */
  mobile_app: [
    'tasks:read',
    'tasks:write',
    'tasks:delete',
    'lists:read',
    'lists:write',
    'lists:delete',
    'lists:manage_members',
    'projects:read',
    'projects:write',
    'projects:delete',
    'comments:read',
    'comments:write',
    'comments:delete',
    'chat:read',
    'chat:write',
    'attachments:read',
    'attachments:write',
    'attachments:delete',
    'contacts:read',
    'contacts:write',
    'user:read',
    'user:write',
    'public:read',
    'public:write',
  ] as OAuthScope[],

  /**
   * Read-only access for monitoring and analytics tools
   */
  readonly: [
    'tasks:read',
    'lists:read',
    'comments:read',
    'attachments:read',
    'user:read',
    'public:read',
  ] as OAuthScope[],

  /**
   * AI agents need task and comment access for automation
   */
  ai_agent: [
    'tasks:read',
    'tasks:write',
    'lists:read',
    'lists:configure',
    'comments:read',
    'comments:write',
    'chat:read',
    'chat:write',
    'attachments:read',
    'user:read',
    'sse:connect',
  ] as OAuthScope[],

  /**
   * A CI job or script that reads tasks and reports back on them: the narrowest
   * set that covers "post the preview link on the task" (ADEV-401)
   */
  ci_script: [
    'tasks:read',
    'tasks:write',
    'comments:read',
    'comments:write',
    'attachments:read',
  ] as OAuthScope[],

  /**
   * Task-only access for simple integrations
   */
  tasks_only: [
    'tasks:read',
    'tasks:write',
    'tasks:delete',
  ] as OAuthScope[],

  /**
   * Public list browser (read-only public content)
   */
  public_readonly: [
    'public:read',
  ] as OAuthScope[],
} as const

export type ScopeGroup = keyof typeof SCOPE_GROUPS

/**
 * Check if a scope string is valid
 */
export function isValidScope(scope: string): scope is OAuthScope {
  // Own properties only: `in` would also accept `toString`, `__proto__` and
  // the rest of Object.prototype as scope names (AWTD-1513 review).
  return typeof scope === 'string' && Object.prototype.hasOwnProperty.call(OAUTH_SCOPES, scope)
}

/**
 * Validate an array of scopes
 * @returns Array of valid scopes, filtering out invalid ones
 */
export function validateScopes(scopes: string[]): OAuthScope[] {
  return scopes.filter(isValidScope)
}

/**
 * The wildcard scope grants full account access and must NEVER be
 * registerable from a user-supplied request body — otherwise any caller who
 * can create an OAuth client could mint one with `['*']` and self-escalate.
 * It is reserved for session-based/internal auth only.
 */
export function isRegisterableScope(scope: string): scope is OAuthScope {
  return scope !== '*' && isValidScope(scope)
}

/**
 * Validate scopes supplied by a client-registration request. Strips the
 * wildcard and any unknown scopes. Use this (not `validateScopes`) for any
 * scope list that originates from a request body.
 */
export function validateRegisterableScopes(scopes: string[]): OAuthScope[] {
  return scopes.filter(isRegisterableScope)
}

/**
 * The entries of a request-supplied scope list that are NOT registerable —
 * unknown names, the wildcard, anything that is not a string. Empty means the
 * whole list is acceptable.
 *
 * `validateRegisterableScopes` strips bad entries silently, which suits
 * provisioning code that owns its own list. An owner editing a connection's
 * scopes by hand (AWTD-1513) should instead be told which entry was refused,
 * so the route rejects the request rather than saving a set nobody asked for.
 */
export function unregisterableScopes(scopes: readonly unknown[]): string[] {
  return scopes
    .filter(scope => typeof scope !== 'string' || !isRegisterableScope(scope))
    // Never String() an arbitrary entry: `{"toString":null}` is valid JSON and
    // String() on it throws, turning a 400 into a 500.
    .map(scope => (typeof scope === 'string' ? scope : `<${scope === null ? 'null' : typeof scope}>`))
}

/**
 * Check if requested scopes are satisfied by granted scopes
 * Handles wildcard scope ('*') which grants all permissions
 */
export function hasRequiredScopes(
  grantedScopes: string[],
  requiredScopes: string[]
): boolean {
  // Wildcard grants everything
  if (grantedScopes.includes('*')) {
    return true
  }

  // Check if all required scopes are granted
  return requiredScopes.every(scope => grantedScopes.includes(scope))
}

/**
 * Is this the name of a real scope group?
 *
 * Bound 4 of scope reconciliation: widening is bounded by a NAMED group, and
 * an unrecognised name grants nothing rather than defaulting open. It lives
 * here rather than in `scope-reconcile.ts` because two paths now need it —
 * reconciliation on token issuance, and adoption from Settings (AWTD-962) —
 * and a bound written twice is a bound that will disagree with itself.
 *
 * `'*'` is not a group name, so it is rejected here like any other unknown.
 */
export function isScopeGroup(name: string | null | undefined): name is ScopeGroup {
  return !!name && Object.prototype.hasOwnProperty.call(SCOPE_GROUPS, name)
}

/**
 * Get scope group by name
 */
export function getScopeGroup(group: ScopeGroup): OAuthScope[] {
  return SCOPE_GROUPS[group]
}

/**
 * The locale-file key for a scope's description (AWTD-1601): `tasks:read` ->
 * `oauthScopes.tasks_read`, `*` -> `oauthScopes.all`. OAUTH_SCOPES above stays
 * the English source and the API's own wording.
 */
export function scopeMessageKey(scope: string): string {
  return `oauthScopes.${scope === '*' ? 'all' : scope.replace(/[^a-z0-9]/gi, '_')}`
}

/** A scope's description in the reader's language, falling back to the English. */
export function localizedScopeDescription(scope: string, t: (key: string) => string): string {
  const key = scopeMessageKey(scope)
  const value = t(key)
  return value && value !== key ? value : getScopeDescription(scope)
}

/**
 * Get human-readable description for a scope
 */
export function getScopeDescription(scope: string): string {
  if (isValidScope(scope)) {
    return OAUTH_SCOPES[scope]
  }
  return 'Unknown scope'
}

/**
 * Parse scope string from OAuth request (space-separated)
 */
export function parseScopeString(scopeString: string): OAuthScope[] {
  const scopes = scopeString.split(' ').map(s => s.trim()).filter(Boolean)
  return validateScopes(scopes)
}

/**
 * Format scopes array as OAuth scope string (space-separated)
 */
export function formatScopeString(scopes: string[]): string {
  return scopes.join(' ')
}

/**
 * Get all available scopes (excluding wildcard)
 */
export function getAllScopes(): OAuthScope[] {
  return Object.keys(OAUTH_SCOPES).filter(s => s !== '*') as OAuthScope[]
}
