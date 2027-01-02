/**
 * OAuth Client Manager
 *
 * Manages OAuth client applications (registration, credentials, validation).
 */

import { prisma } from '@/lib/prisma'
import { definedOnly } from '@/lib/prisma-values'
import crypto from 'crypto'
import { DEVICE_CODE_GRANT } from './device-grant'
import { hashClientSecret, verifyClientSecret } from './oauth-token-manager'
import {
  SCOPE_GROUPS,
  isScopeGroup,
  validateRegisterableScopes,
  type OAuthScope,
  type ScopeGroup,
} from './oauth-scopes'
import { reconcileClientScopes } from './scope-reconcile'
import { runtimeBindingEnrollmentEnabled } from '@/lib/env'
import { MESSAGES_SERVICE_SCOPE } from '@/lib/messages-service-access'

/**
 * The scopes a request may give a client. The Messages service's own scope (ADEV-1377) only
 * where such a service can be approved: anywhere else it would just make the client useless.
 */
function grantableScopes(requested: string[]): OAuthScope[] {
  return validateRegisterableScopes(requested).filter(
    scope => scope !== MESSAGES_SERVICE_SCOPE || runtimeBindingEnrollmentEnabled(),
  )
}

/**
 * Generate client ID
 */
function generateClientId(): string {
  return `astrid_client_${crypto.randomBytes(16).toString('hex')}`
}

/**
 * Generate client secret
 */
function generateClientSecret(): string {
  return crypto.randomBytes(32).toString('hex')
}

export interface CreateOAuthClientParams {
  userId: string
  name: string
  description?: string
  redirectUris?: string[]
  grantTypes?: string[]
  scopes?: string[]
  /**
   * Which SCOPE_GROUPS entry these scopes came from. Recording it lets the
   * client be topped up to that group on use instead of by a hand-written
   * UPDATE against production (task 9ebfaba7). Omit it and the client is never
   * reconciled — which is the right default for anything bespoke.
   */
  scopeGroup?: ScopeGroup
}

export interface OAuthClientCredentials {
  clientId: string
  clientSecret: string
  name: string
  description: string | null
  redirectUris: string[]
  grantTypes: string[]
  scopes: string[]
  createdAt: Date
}

export interface PublicOAuthClientRegistration {
  name: string
  redirectUris: string[]
  scopes: OAuthScope[]
  /** Omitted means the browser sign-in alone. */
  grantTypes?: string[]
}

const BROWSER_GRANTS = ['authorization_code', 'refresh_token']

interface DynamicClientRegistrationBody {
  client_name?: unknown
  redirect_uris?: unknown
  token_endpoint_auth_method?: unknown
  grant_types?: unknown
  response_types?: unknown
  scope?: unknown
}

function isSafeRedirectUri(value: string): boolean {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:') return true
    if (url.protocol !== 'http:') return false
    return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  } catch {
    return false
  }
}

/**
 * Validate RFC 7591 registration input for an OAuth public client.
 *
 * Astrid deliberately registers only the shape MCP hosts need: authorization
 * code + refresh token, no client secret, and exact HTTPS/loopback redirects.
 * A client may also ask for the short-code grant (ADEV-1618), and one that asks
 * for nothing else has no browser to send back, so it needs no redirect.
 */
export function validatePublicClientRegistration(
  body: DynamicClientRegistrationBody,
): PublicOAuthClientRegistration {
  const grantTypes = body.grant_types ?? BROWSER_GRANTS
  if (
    !Array.isArray(grantTypes) ||
    !(grantTypes.includes('authorization_code') || grantTypes.includes(DEVICE_CODE_GRANT)) ||
    grantTypes.some(grant => !BROWSER_GRANTS.includes(grant) && grant !== DEVICE_CODE_GRANT)
  ) {
    throw new Error('Only authorization_code, refresh_token and device_code grants are supported')
  }
  const usesBrowser = grantTypes.includes('authorization_code')

  const redirectUris = body.redirect_uris ?? []
  if (!Array.isArray(redirectUris) || (usesBrowser && redirectUris.length === 0)) {
    throw new Error('redirect_uris must contain at least one redirect URI')
  }
  if (
    redirectUris.length > 10 ||
    !redirectUris.every(uri => typeof uri === 'string' && isSafeRedirectUri(uri))
  ) {
    throw new Error('redirect_uris contains an invalid redirect URI')
  }

  const authMethod = body.token_endpoint_auth_method ?? 'none'
  if (authMethod !== 'none') {
    // Task 4b41ab22: the authorization-server metadata advertises
    // client_secret_post, so connectors whose DCR default is confidential
    // land here. Fail with an actionable next step, not an opaque rejection.
    throw new Error(
      'token_endpoint_auth_method must be "none" for dynamic registration; ' +
        'create confidential clients in Settings → Agents & Connections (Developer)'
    )
  }

  const responseTypes = body.response_types ?? ['code']
  const noResponseTypes = !usesBrowser && Array.isArray(responseTypes) && responseTypes.length === 0
  if (
    !noResponseTypes &&
    (!Array.isArray(responseTypes) ||
      responseTypes.length !== 1 ||
      responseTypes[0] !== 'code')
  ) {
    throw new Error('Only response_type code is supported')
  }

  const scopeTokens =
    typeof body.scope === 'string'
      ? body.scope.split(' ').map(scope => scope.trim()).filter(Boolean)
      : [...SCOPE_GROUPS.ai_agent]
  const scopes = grantableScopes(scopeTokens)
  if (scopes.length !== scopeTokens.length || scopes.length === 0) {
    throw new Error('scope contains an invalid or unsupported scope')
  }

  return {
    name:
      typeof body.client_name === 'string' && body.client_name.trim()
        ? body.client_name.trim().slice(0, 120)
        : 'MCP Client',
    redirectUris: [...new Set(redirectUris as string[])],
    scopes,
    grantTypes: [
      ...(usesBrowser ? ['authorization_code'] : []),
      'refresh_token',
      ...(grantTypes.includes(DEVICE_CODE_GRANT) ? [DEVICE_CODE_GRANT] : []),
    ],
  }
}

export async function createPublicOAuthClient(
  params: PublicOAuthClientRegistration,
): Promise<{
  clientId: string
  clientSecret?: never
  tokenEndpointAuthMethod: 'none'
  name: string
  redirectUris: string[]
  grantTypes: string[]
  scopes: string[]
  createdAt: Date
}> {
  const clientId = generateClientId()
  const client = await prisma.oAuthClient.create({
    data: {
      clientId,
      clientSecret: null,
      tokenEndpointAuthMethod: 'none',
      name: params.name,
      userId: null,
      redirectUris: params.redirectUris,
      grantTypes: params.grantTypes ?? BROWSER_GRANTS,
      scopes: params.scopes,
      isActive: true,
    },
  })

  return {
    clientId: client.clientId,
    tokenEndpointAuthMethod: 'none',
    name: client.name,
    redirectUris: client.redirectUris,
    grantTypes: client.grantTypes,
    scopes: client.scopes,
    createdAt: client.createdAt,
  }
}

/**
 * Create a new OAuth client application
 */
export async function createOAuthClient(
  params: CreateOAuthClientParams
): Promise<OAuthClientCredentials> {
  const clientId = generateClientId()
  const clientSecret = generateClientSecret()
  const clientSecretHash = hashClientSecret(clientSecret)

  // Registration input must never yield the wildcard scope (self-escalation).
  const validScopes = params.scopes ? grantableScopes(params.scopes) : [
    'tasks:read',
    'tasks:write',
    'lists:read',
    'lists:write',
  ]

  const grantTypes = params.grantTypes || ['client_credentials']

  const client = await prisma.oAuthClient.create({
    data: {
      clientId,
      clientSecret: clientSecretHash,
      tokenEndpointAuthMethod: 'client_secret_post',
      name: params.name,
      ...definedOnly({ description: params.description }),
      userId: params.userId,
      redirectUris: params.redirectUris || [],
      grantTypes,
      scopes: validScopes,
      scopeGroup: params.scopeGroup ?? null,
      isActive: true,
    },
  })

  return {
    clientId: client.clientId,
    clientSecret, // Return plain secret only once!
    name: client.name,
    description: client.description,
    redirectUris: client.redirectUris,
    grantTypes: client.grantTypes,
    scopes: client.scopes,
    createdAt: client.createdAt,
  }
}

/** The replaced secret still counts while its overlap window is open (ADEV-402). */
function matchesPreviousSecret(
  client: { previousClientSecret: string | null; previousSecretExpiresAt: Date | null },
  clientSecret: string,
): boolean {
  return (
    !!client.previousClientSecret &&
    !!client.previousSecretExpiresAt &&
    client.previousSecretExpiresAt.getTime() > Date.now() &&
    verifyClientSecret(clientSecret, client.previousClientSecret)
  )
}

/**
 * Validate client credentials
 */
export async function validateClientCredentials(
  clientId: string,
  clientSecret: string
): Promise<{
  id: string
  clientId: string
  userId: string
  scopes: string[]
  grantTypes: string[]
  redirectUris: string[]
  user: {
    id: string
    email: string
    isAIAgent: boolean
  }
} | null> {
  const client = await validateOAuthClient(clientId, clientSecret)

  if (!client || !client.userId || !client.user) {
    return null
  }

  return {
    id: client.id,
    clientId: client.clientId,
    userId: client.userId,
    scopes: client.scopes,
    grantTypes: client.grantTypes,
    redirectUris: client.redirectUris,
    user: client.user,
  }
}

/**
 * Authenticate either a confidential client or an RFC 7591 public client.
 *
 * A supplied client_secret is ignored for public clients (authMethod
 * 'none'): there is no stored secret to verify against, and generic OAuth
 * clients routinely attach the parameter anyway. S256 PKCE — mandatory at
 * authorize time and verified with timingSafeEqual at redemption — is the
 * real protection for public clients (task 1ae5501e).
 */
export async function validateOAuthClient(
  clientId: string,
  clientSecret?: string,
): Promise<{
  id: string
  clientId: string
  clientSecret: string | null
  tokenEndpointAuthMethod: string
  userId: string | null
  scopes: string[]
  grantTypes: string[]
  redirectUris: string[]
  user: {
    id: string
    email: string
    isAIAgent: boolean
  } | null
} | null> {
  const client = await prisma.oAuthClient.findUnique({
    where: {
      clientId,
      isActive: true,
    },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          isAIAgent: true,
        },
      },
    },
  })

  if (!client) {
    return null
  }

  const authMethod = client.tokenEndpointAuthMethod || 'client_secret_post'
  if (authMethod !== 'none') {
    if (
      authMethod !== 'client_secret_post' ||
      !clientSecret ||
      !client.clientSecret ||
      !(
        verifyClientSecret(clientSecret, client.clientSecret) ||
        matchesPreviousSecret(client, clientSecret)
      )
    ) {
      return null
    }
  } else if (client.clientSecret) {
    // authMethod === 'none' with a STORED secret is a data inconsistency,
    // not a client quirk — something wrote a confidential secret against a
    // public auth method. Keep failing closed there: ignoring the parameter
    // would let anyone holding only the clientId authenticate as a client
    // whose secret was meant to be required.
    return null
  }
  // authMethod === 'none' with no stored secret: public client. A supplied
  // client_secret is ignored — there is nothing to verify it against, and
  // generic OAuth clients attach one anyway (task 1ae5501e).

  return { ...client, tokenEndpointAuthMethod: authMethod }
}

/**
 * Get OAuth client by ID (without secret)
 */
export async function getOAuthClient(clientId: string) {
  return await prisma.oAuthClient.findUnique({
    where: { clientId },
    select: {
      id: true,
      clientId: true,
      name: true,
      description: true,
      userId: true,
      redirectUris: true,
      grantTypes: true,
      scopes: true,
      scopeGroup: true,
      isActive: true,
      createdAt: true,
      updatedAt: true,
      lastUsedAt: true,
      secretRotatedAt: true,
      previousSecretExpiresAt: true,
    },
  })
}

/**
 * List OAuth clients for a user
 */
export async function listUserOAuthClients(userId: string) {
  return await prisma.oAuthClient.findMany({
    where: { userId },
    select: {
      id: true,
      clientId: true,
      name: true,
      description: true,
      redirectUris: true,
      grantTypes: true,
      scopes: true,
      scopeGroup: true,
      isActive: true,
      createdAt: true,
      updatedAt: true,
      lastUsedAt: true,
      secretRotatedAt: true,
      previousSecretExpiresAt: true,
    },
    orderBy: { createdAt: 'desc' },
  })
}

/**
 * Update OAuth client
 */
export async function updateOAuthClient(
  clientId: string,
  userId: string,
  updates: {
    name?: string
    description?: string
    redirectUris?: string[]
    scopes?: string[]
    /** `null` stops the client following its scope group (AWTD-1513). */
    scopeGroup?: null
    isActive?: boolean
  }
) {
  // Validate ownership
  const client = await prisma.oAuthClient.findFirst({
    where: { clientId, userId },
  })

  if (!client) {
    throw new Error('OAuth client not found or access denied')
  }

  const data: any = {}
  if (updates.name !== undefined) data.name = updates.name
  if (updates.description !== undefined) data.description = updates.description
  if (updates.redirectUris !== undefined) data.redirectUris = updates.redirectUris
  if (updates.scopes !== undefined) {
    data.scopes = grantableScopes(updates.scopes)
    // A client that follows a group is topped back up to it on every token
    // request, so a scope the owner removed from that group would silently
    // return. An explicit narrowing wins: the client stops following the group
    // (AWTD-1513). Adopting a group again is one click in the same editor.
    if (isScopeGroup(client.scopeGroup)) {
      const kept = new Set<string>(data.scopes)
      if (!SCOPE_GROUPS[client.scopeGroup].every(scope => kept.has(scope))) {
        data.scopeGroup = null
      }
    }
  }
  if (updates.scopeGroup === null) data.scopeGroup = null
  if (updates.isActive !== undefined) data.isActive = updates.isActive

  return await prisma.oAuthClient.update({
    where: { id: client.id },
    data,
    select: {
      id: true,
      clientId: true,
      name: true,
      description: true,
      redirectUris: true,
      grantTypes: true,
      scopes: true,
      scopeGroup: true,
      isActive: true,
      createdAt: true,
      updatedAt: true,
      lastUsedAt: true,
      secretRotatedAt: true,
      previousSecretExpiresAt: true,
    },
  })
}

/**
 * The caller named a group that does not exist.
 *
 * A distinct class rather than a message the route string-matches on: the
 * route has to answer 400 for this and 404 for an unowned client, and telling
 * them apart by `message.startsWith(...)` is a contract held together by
 * prose. It also lets the route return the sentence deliberately, instead of
 * forwarding whatever an exception happened to carry.
 */
export class UnknownScopeGroupError extends Error {
  constructor(readonly group: string) {
    super(`Unknown scope group: ${group}`)
    this.name = 'UnknownScopeGroupError'
  }
}

/**
 * Adopt a client into a scope group, and top its scopes up to that group's
 * current contents (AWTD-962).
 *
 * `reconcileClientScopes` already knows how to widen a client safely, but its
 * first bound is "no group, no change" — so it is a no-op for every client
 * that predates the column, which on 2026-09-19 was every client in
 * production. The three code paths that stamp a group each own one known
 * client; a connection created in Settings → API Access is reachable from none
 * of them, and nothing in the row marks it as an agent connection. Without
 * this, the only way such a connection gains `chat:read`/`chat:write` is a
 * hand-written UPDATE against production — which is the thing being replaced.
 *
 * So adoption is an act by the connection's OWNER, on their own client.
 *
 * It writes `scopeGroup` and NOTHING ELSE. Every decision about which scopes
 * may be added — union not replace, never the wildcard, bounded by the named
 * group — stays in `reconcileClientScopes`, because a second copy of those
 * bounds here would be free to drift out of agreement with the first.
 */
export async function adoptClientScopeGroup(
  clientId: string,
  userId: string,
  group: string,
): Promise<{
  changed: boolean
  added: OAuthScope[]
  client: Awaited<ReturnType<typeof getOAuthClient>>
}> {
  // Bound 4, before touching the database: an unrecognised name grants
  // nothing rather than defaulting open. `'*'` is not a group name and is
  // rejected here like any other unknown.
  if (!isScopeGroup(group)) {
    throw new UnknownScopeGroupError(group)
  }

  // Ownership and existence in one predicate, so a client the caller does not
  // own is indistinguishable from one that does not exist.
  const client = await prisma.oAuthClient.findFirst({
    where: { clientId, userId },
    select: { id: true },
  })

  if (!client) {
    throw new Error('OAuth client not found or access denied')
  }

  // Stamp FIRST: reconciliation reads `scopeGroup` back off the row, so
  // calling it before this write would return UNCHANGED and do nothing.
  await prisma.oAuthClient.update({
    where: { id: client.id },
    data: { scopeGroup: group },
  })

  const { changed, added } = await reconcileClientScopes(client.id)

  return { changed, added, client: await getOAuthClient(clientId) }
}

/**
 * Delete OAuth client (and all associated tokens)
 */
export async function deleteOAuthClient(
  clientId: string,
  userId: string
): Promise<boolean> {
  // Validate ownership
  const client = await prisma.oAuthClient.findFirst({
    where: { clientId, userId },
  })

  if (!client) {
    return false
  }

  // Delete client (CASCADE will delete tokens and auth codes)
  await prisma.oAuthClient.delete({
    where: { id: client.id },
  })

  return true
}

/**
 * Regenerate client secret
 */
export async function regenerateClientSecret(
  clientId: string,
  userId: string
): Promise<string> {
  // Validate ownership
  const client = await prisma.oAuthClient.findFirst({
    where: { clientId, userId },
  })

  if (!client) {
    throw new Error('OAuth client not found or access denied')
  }

  const newSecret = generateClientSecret()
  const newSecretHash = hashClientSecret(newSecret)

  await prisma.oAuthClient.update({
    where: { id: client.id },
    // ADEV-657: regenerate is the emergency kill, so it also ends any overlap.
    data: { clientSecret: newSecretHash, previousClientSecret: null, previousSecretExpiresAt: null },
  })

  return newSecret
}

export const DEFAULT_SECRET_OVERLAP_HOURS = 24
export const MAX_SECRET_OVERLAP_HOURS = 24 * 30

/** A rotation the caller cannot make: no such client, or a bad overlap. */
export class SecretRotationError extends Error {
  constructor(readonly reason: 'not_found' | 'bad_overlap', message: string) {
    super(message)
    this.name = 'SecretRotationError'
  }
}

export interface RotatedClientSecret {
  clientId: string
  clientSecret: string
  /** When the replaced secret stops working; null when it was revoked now. */
  previousSecretExpiresAt: Date | null
  rotatedAt: Date
}

/**
 * Rotate a client's secret, keeping the client ID, scopes and history
 * (ADEV-402). The replaced secret stays valid for `overlapHours` so consumers
 * can be updated without an outage; 0 revokes it now. Records who rotated it.
 */
export async function rotateClientSecret(
  clientId: string,
  userId: string,
  options: { overlapHours?: number } = {},
): Promise<RotatedClientSecret> {
  const overlapHours = options.overlapHours ?? DEFAULT_SECRET_OVERLAP_HOURS
  if (!Number.isFinite(overlapHours) || overlapHours < 0 || overlapHours > MAX_SECRET_OVERLAP_HOURS) {
    throw new SecretRotationError('bad_overlap', `overlapHours must be between 0 and ${MAX_SECRET_OVERLAP_HOURS}`)
  }

  const client = await prisma.oAuthClient.findFirst({
    where: { clientId, userId },
  })

  if (!client || !client.isActive) {
    throw new SecretRotationError('not_found', 'OAuth client not found or access denied')
  }
  if (client.tokenEndpointAuthMethod === 'none' || !client.clientSecret) {
    throw new SecretRotationError('not_found', 'Public clients have no secret to rotate')
  }

  const newSecret = generateClientSecret()
  const now = new Date()
  const expiresAt = overlapHours > 0 ? new Date(now.getTime() + overlapHours * 3_600_000) : null

  await prisma.oAuthClient.update({
    where: { id: client.id },
    data: {
      clientSecret: hashClientSecret(newSecret),
      previousClientSecret: expiresAt ? client.clientSecret : null,
      previousSecretExpiresAt: expiresAt,
      secretRotatedAt: now,
      secretRotatedById: userId,
    },
  })

  return {
    clientId: client.clientId,
    clientSecret: newSecret,
    previousSecretExpiresAt: expiresAt,
    rotatedAt: now,
  }
}

/**
 * Check if client supports a grant type
 */
export function supportsGrantType(
  grantTypes: string[],
  requestedGrantType: string
): boolean {
  return grantTypes.includes(requestedGrantType)
}

/**
 * Validate redirect URI against client's registered URIs
 */
export function validateRedirectUri(
  registeredUris: string[],
  requestedUri: string
): boolean {
  if (registeredUris.includes(requestedUri)) return true

  let requested: URL
  try {
    requested = new URL(requestedUri)
  } catch {
    return false
  }

  const loopbackIpHosts = new Set(['127.0.0.1', '[::1]'])
  if (requested.protocol !== 'http:' || !loopbackIpHosts.has(requested.hostname)) {
    return false
  }

  return registeredUris.some(registeredUri => {
    try {
      const registered = new URL(registeredUri)
      return (
        registered.protocol === 'http:' &&
        registered.hostname === requested.hostname &&
        registered.pathname === requested.pathname &&
        registered.search === requested.search &&
        registered.hash === requested.hash &&
        registered.username === requested.username &&
        registered.password === requested.password
      )
    } catch {
      return false
    }
  })
}
