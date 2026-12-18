/**
 * Which API credential a request presents, read from its headers alone (ADEV-936).
 *
 * Pure: no database, no auth stack. lib/api-auth-middleware.ts authenticates with these, and
 * lib/analytics-events.ts classifies a request as API traffic with the same answer, so the two can
 * never disagree about what counts as a token. They did: analytics tested `Authorization: Bearer`
 * only, and every `X-OAuth-Token` caller (the scripts, the ship bot, the agent loops) was counted
 * as an unknown interface.
 *
 * Takes anything with `headers.get`, so the middleware's forwarded-headers shim works too.
 */

type HasHeaders = { headers: { get(name: string): string | null } }

/**
 * Extract OAuth token from request headers
 * Supports:
 * - Authorization: Bearer {token}
 * - X-OAuth-Token: {token}
 */
export function extractOAuthToken(req: HasHeaders): string | null {
  // Check Authorization header
  const authHeader = req.headers.get('authorization')
  if (authHeader?.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim()
    if (token.startsWith('astrid_') && !token.startsWith('astrid_mcp_')) {
      return token
    }
  }

  // Check X-OAuth-Token header
  const oauthHeader = req.headers.get('x-oauth-token')
  if (oauthHeader && oauthHeader.startsWith('astrid_')) {
    return oauthHeader.trim()
  }

  return null
}

/**
 * Extract legacy MCP token from request headers
 * Supports:
 * - X-MCP-Access-Token: {token}
 * - Authorization: Bearer {token} (if starts with astrid_mcp_)
 */
export function extractMCPToken(req: HasHeaders): string | null {
  // Check X-MCP-Access-Token header
  const mcpHeader = req.headers.get('x-mcp-access-token')
  if (mcpHeader && mcpHeader.trim().length > 0) {
    return mcpHeader.trim()
  }

  // Check Authorization header for MCP token
  const authHeader = req.headers.get('authorization')
  if (authHeader?.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim()
    if (token.startsWith('astrid_mcp_')) {
      return token
    }
  }

  return null
}

/**
 * Is this request presenting an API token rather than a browser session?
 *
 * For routes that serve BOTH a cookie-bearing browser and API clients, and so
 * cannot simply wrap themselves in `withAuth`. They need to know which scheme
 * is in play before authenticating, because a scope gate is meaningful for a
 * token and meaningless for a session — `AuthContext.scopes` is empty on the
 * session path, so checking scopes unconditionally would lock the web app out
 * of its own data.
 *
 * Exported so those routes do not each re-implement the header sniff. The one
 * that already did (`app/api/sse/route.ts`) tests only `Authorization: Bearer`
 * and is therefore blind to `X-OAuth-Token` — the same omission that made
 * secure-files unreachable for every OAuth client (AWTD-982).
 */
export function hasApiTokenCredential(req: HasHeaders): boolean {
  return extractOAuthToken(req) !== null || extractMCPToken(req) !== null
}
