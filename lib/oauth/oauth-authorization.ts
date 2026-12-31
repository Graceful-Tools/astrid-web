import { createLogger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { supportsGrantType, validateRedirectUri } from './oauth-client-manager'
import {
  formatScopeString,
  parseScopeString,
  validateScopes,
  type OAuthScope,
} from './oauth-scopes'
import { generateAuthorizationCode } from './oauth-token-manager'
import { resolveConsentAgentMailbox, type ConsentAgentMailbox } from './agent-consent'

const log = createLogger('oauth.oauth-authorization')

export class OAuthAuthorizationError extends Error {
  public readonly code: string
  public readonly status: number

  constructor(code: string, message: string, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

export interface AuthorizationRequestParams {
  clientId?: string
  redirectUri?: string
  scope?: string
  state?: string
  responseType?: string
  codeChallenge?: string
  codeChallengeMethod?: string
}

export interface AuthorizationClient {
  id: string
  clientId: string
  name: string
  description: string | null
  redirectUris: string[]
  grantTypes: string[]
  scopes: OAuthScope[]
  tokenEndpointAuthMethod: string
  owner: {
    id: string
    name: string | null
    email: string | null
  } | null
}

export interface AuthorizationContext {
  client: AuthorizationClient
  redirectUri: string
  scopes: OAuthScope[]
  state?: string
  codeChallenge?: string
  codeChallengeMethod?: 'S256'
}

function normalizeScopeString(scopes: OAuthScope[]): string {
  return formatScopeString(scopes)
}

/** A SHA-256 digest in unpadded base64url is always exactly 43 characters. */
const S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/

/**
 * Some MCP clients may send an S256 challenge and leave the method out (ADEV-1462).
 * RFC 7636 reads that as `plain`, which we never accept, so S256 is assumed
 * instead. This grants nothing: the code exchange hashes the verifier, so a
 * client that really meant `plain` is refused there. An explicit method is
 * returned untouched for the caller to judge.
 */
function effectiveChallengeMethod(challenge?: string, method?: string): string | undefined {
  return !method && challenge && S256_CHALLENGE.test(challenge) ? 'S256' : method
}

/**
 * Record why PKCE was refused. Never the challenge, state or code. The method is
 * caller-supplied, so a value too long to be a method name is not written out:
 * it may be a challenge in the wrong field.
 */
function logPkceRefusal(method: string | undefined, clientName: string, redirectUri: string) {
  let codeChallengeMethod = method || '(missing)'
  if (codeChallengeMethod.length > 16) {
    codeChallengeMethod = `(${codeChallengeMethod.length} characters)`
  }
  log.warn(
    {
      codeChallengeMethod,
      clientName,
      redirectHost: URL.canParse(redirectUri) ? new URL(redirectUri).host : '(unparseable)',
    },
    'Refused an OAuth authorization request over its PKCE parameters',
  )
}

/**
 * The scopes a sign-in asks for: everything the client holds, or the subset it
 * names. Shared by the browser and short-code sign-ins (ADEV-1618).
 */
export function resolveRequestedScopes(clientScopes: string[], scope?: string): OAuthScope[] {
  const availableScopes = validateScopes(clientScopes)
  if (!availableScopes.length) {
    throw new OAuthAuthorizationError('server_error', 'Client has no valid scopes configured')
  }
  if (!scope) return Array.from(new Set(availableScopes))

  const scopeTokens = scope.split(' ').map(s => s.trim()).filter(Boolean)
  if (!scopeTokens.length) {
    throw new OAuthAuthorizationError('invalid_scope', 'No scopes requested')
  }

  const parsedScopes = parseScopeString(scope)
  if (parsedScopes.length !== scopeTokens.length) {
    throw new OAuthAuthorizationError('invalid_scope', 'One or more scopes are invalid')
  }

  const unauthorizedScopes = parsedScopes.filter(s => !availableScopes.includes(s))
  if (unauthorizedScopes.length) {
    throw new OAuthAuthorizationError(
      'invalid_scope',
      `Client is not allowed to request scopes: ${unauthorizedScopes.join(', ')}`
    )
  }
  return Array.from(new Set(parsedScopes))
}

export async function validateAuthorizationRequest(
  params: AuthorizationRequestParams
): Promise<AuthorizationContext> {
  const {
    clientId,
    redirectUri,
    scope,
    state,
    responseType,
    codeChallenge,
    codeChallengeMethod,
  } = params

  if (!clientId) {
    throw new OAuthAuthorizationError('invalid_client', 'Missing client_id')
  }

  if (!redirectUri) {
    throw new OAuthAuthorizationError('invalid_request', 'Missing redirect_uri')
  }

  if (responseType && responseType !== 'code') {
    throw new OAuthAuthorizationError(
      'unsupported_response_type',
      'Only response_type=code is supported'
    )
  }

  const clientRecord = await prisma.oAuthClient.findFirst({
    where: {
      clientId,
      isActive: true,
    },
    select: {
      id: true,
      clientId: true,
      name: true,
      description: true,
      redirectUris: true,
      grantTypes: true,
      scopes: true,
      tokenEndpointAuthMethod: true,
      user: {
        select: {
          id: true,
          name: true,
          email: true,
        },
      },
    },
  })

  if (!clientRecord) {
    throw new OAuthAuthorizationError('invalid_client', 'OAuth client not found')
  }

  if (!supportsGrantType(clientRecord.grantTypes, 'authorization_code')) {
    throw new OAuthAuthorizationError(
      'unauthorized_client',
      'Client does not support authorization_code grant'
    )
  }

  if (!validateRedirectUri(clientRecord.redirectUris, redirectUri)) {
    throw new OAuthAuthorizationError('invalid_grant', 'Invalid redirect_uri')
  }

  const isPublicClient = clientRecord.tokenEndpointAuthMethod === 'none'
  const challengeMethod = effectiveChallengeMethod(codeChallenge, codeChallengeMethod)
  if (codeChallenge && challengeMethod !== 'S256') {
    logPkceRefusal(codeChallengeMethod, clientRecord.name, redirectUri)
    throw new OAuthAuthorizationError(
      'invalid_request',
      'Only code_challenge_method=S256 is supported',
    )
  }
  if (
    isPublicClient &&
    (!codeChallenge ||
      challengeMethod !== 'S256' ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge))
  ) {
    logPkceRefusal(codeChallengeMethod, clientRecord.name, redirectUri)
    throw new OAuthAuthorizationError(
      'invalid_request',
      'Public OAuth clients require an S256 PKCE code challenge',
    )
  }

  const availableScopes = validateScopes(clientRecord.scopes)
  const uniqueScopes = resolveRequestedScopes(clientRecord.scopes, scope)

  const client: AuthorizationClient = {
    id: clientRecord.id,
    clientId: clientRecord.clientId,
    name: clientRecord.name,
    description: clientRecord.description,
    redirectUris: clientRecord.redirectUris,
    grantTypes: clientRecord.grantTypes,
    scopes: availableScopes,
    tokenEndpointAuthMethod: clientRecord.tokenEndpointAuthMethod,
    owner: clientRecord.user
      ? {
          id: clientRecord.user.id,
          name: clientRecord.user.name,
          email: clientRecord.user.email,
        }
      : null,
  }

  return {
    client,
    redirectUri,
    scopes: uniqueScopes,
    state: state || undefined,
    codeChallenge: codeChallenge || undefined,
    codeChallengeMethod: codeChallenge ? 'S256' : undefined,
  }
}

/**
 * `agentMailbox` is re-derived from the client here rather than taken on trust: the
 * caller passes the identity it displayed, and a mismatch is a hard error. That keeps
 * the granted identity pinned to the connecting harness — Claude Code cannot end up
 * authoring as `copilot@` (which is exactly what the hardcoded version did).
 */
export async function createAuthorizationRedirect(
  userId: string,
  context: AuthorizationContext,
  agentMailbox?: ConsentAgentMailbox,
): Promise<{ redirectUrl: string; code: string }> {
  if (
    agentMailbox &&
    (context.client.tokenEndpointAuthMethod !== 'none' || context.client.owner)
  ) {
    throw new OAuthAuthorizationError(
      'invalid_request',
      'Agent authorship consent is available only to a public MCP client',
    )
  }
  if (agentMailbox && resolveConsentAgentMailbox(context.client) !== agentMailbox) {
    throw new OAuthAuthorizationError(
      'invalid_request',
      `The ${agentMailbox} agent identity is not available to this client`,
    )
  }

  const code = await generateAuthorizationCode(
    context.client.id,
    userId,
    context.redirectUri,
    context.scopes,
    context.codeChallenge,
    context.codeChallengeMethod,
    agentMailbox,
  )

  const redirectUrl = new URL(context.redirectUri)
  redirectUrl.searchParams.set('code', code)
  redirectUrl.searchParams.set('scope', normalizeScopeString(context.scopes))

  if (context.state) {
    redirectUrl.searchParams.set('state', context.state)
  }

  return {
    redirectUrl: redirectUrl.toString(),
    code,
  }
}

export function buildErrorRedirect(
  context: AuthorizationContext,
  error: string,
  description?: string
): string {
  const redirectUrl = new URL(context.redirectUri)
  redirectUrl.searchParams.set('error', error)
  if (description) {
    redirectUrl.searchParams.set('error_description', description)
  }
  if (context.state) {
    redirectUrl.searchParams.set('state', context.state)
  }
  return redirectUrl.toString()
}
