import { agentEmail } from '@/lib/brand/agent-emails'
import { SCOPE_GROUPS } from '@/lib/oauth/oauth-scopes'
import { connectionEntry, connectionForPreset, type OAuthClientPreset as CatalogPreset } from '@/lib/connections/catalog'

/** The catalog's presets, and the key for answering Messages on the person's own computer (ADEV-1285). */
export type OAuthClientPreset = CatalogPreset | 'ownComputer'

/**
 * The redirect URIs a tool's own sign-in uses, from its connection catalog entry (ADEV-412). Read
 * when asked, not at import: the catalog is astrid-core's (ADEV-441), and in the browser it answers
 * once the door has loaded.
 */
export const OAUTH_REDIRECT_PRESETS = {
  get vscodeCopilot(): readonly string[] {
    return connectionEntry('copilot')?.redirectUris ?? []
  },
}

export function mergeOAuthRedirectUris(currentValue: string, preset: readonly string[]): string {
  const currentUris = currentValue
    .split('\n')
    .map(uri => uri.trim())
    .filter(Boolean)

  return [...new Set([...currentUris, ...preset])].join('\n')
}

/**
 * The client shapes the agents page mints for its own transports.
 *
 * A GitHub Actions queue gate and a self-hosted webhook server both need a
 * client_credentials pair and nothing else — no redirect URI, no grant-type
 * decision, no scope matrix. Those questions are what the developer console
 * asks, which is why "create credentials in API Access" was a detour the
 * reader had no way to answer well. A preset answers them here, once, and
 * follows the `ai_agent` group so a scope added to the group reaches every
 * client minted this way (task 9ebfaba7).
 */
export interface OAuthClientPresetParams {
  name: string
  description: string
  grantTypes: string[]
  scopes: string[]
  scopeGroup: 'ai_agent'
}

/** Display name of the tool each preset serves, read from the connection catalog where it has an entry. */
const presetLabel = (preset: OAuthClientPreset): string =>
  preset === 'ownComputer' ? 'Messages on my computer' : connectionForPreset(preset).name
const OAUTH_CLIENT_PRESETS: readonly string[] = ['githubActions', 'webhookServer', 'ownComputer'] satisfies OAuthClientPreset[]

/**
 * Grant types a client needs, decided by whether it has a redirect URI
 * (ADEV-401). A server-to-server client has none and gets client_credentials
 * alone; authorization_code and refresh_token only make sense with a redirect.
 */
export function grantTypesForRedirectUris(redirectUris: readonly string[]): string[] {
  return redirectUris.length > 0
    ? ['client_credentials', 'authorization_code', 'refresh_token']
    : ['client_credentials']
}

/** A copy-able exchange of a client's secret for a bearer token. The secret is read from the environment, never inlined. */
export function clientCredentialsCurl(origin: string, clientId: string): string {
  return [
    `curl -X POST ${origin}/api/v1/oauth/token \\`,
    '  -d grant_type=client_credentials \\',
    `  -d client_id=${clientId} \\`,
    '  -d client_secret=$ASTRID_CLIENT_SECRET',
  ].join('\n')
}

export function isOAuthClientPreset(value: unknown): value is OAuthClientPreset {
  return typeof value === 'string' && OAUTH_CLIENT_PRESETS.includes(value)
}

export function oauthClientPreset(preset: OAuthClientPreset, agentMailbox: string): OAuthClientPresetParams {
  return {
    name: `${presetLabel(preset)} · ${agentEmail(agentMailbox)}`,
    description: `Minted from Settings → Agents & Connections for the ${agentMailbox} ${presetLabel(preset).toLowerCase()}`,
    grantTypes: ['client_credentials'],
    scopes: [...SCOPE_GROUPS.ai_agent],
    scopeGroup: 'ai_agent',
  }
}
