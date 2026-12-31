/**
 * OAuth Token Endpoint
 *
 * POST /api/v1/oauth/token
 *
 * Handles multiple OAuth 2.0 grant types:
 * - client_credentials
 * - authorization_code
 * - refresh_token
 * - device_code
 */

import { type NextRequest, NextResponse } from 'next/server'
import {
  validateClientCredentials,
  validateOAuthClient,
  supportsGrantType,
  validateRedirectUri,
} from '@/lib/oauth/oauth-client-manager'
import {
  generateAccessToken,
  exchangeAuthorizationCode,
  refreshAccessToken,
} from '@/lib/oauth/oauth-token-manager'
import { parseScopeString } from '@/lib/oauth/oauth-scopes'
import { reconcileClientScopes } from '@/lib/oauth/scope-reconcile'
import { redeemDeviceCode, type DevicePollError } from '@/lib/oauth/device-authorization'
import { DEVICE_CODE_GRANT } from '@/lib/oauth/device-grant'
import { oauthError, parseOAuthBody } from '@/lib/oauth/oauth-http'
import { devicePollRateLimiter, oauthTokenRateLimiter, createRateLimitHeaders } from '@/lib/rate-limiter'
import { createLogger } from '@/lib/logger'

const log = createLogger('v1.oauth.token')

/**
 * POST /api/v1/oauth/token
 */
export async function POST(req: NextRequest) {
  // Read first, because a client polling with a short code has its own limit.
  const params = await parseOAuthBody(req).catch(() => null)
  if (params?.grant_type === DEVICE_CODE_GRANT) return handleDeviceCodeFlow(req, params)

  // Check rate limit to prevent brute force attacks
  // Redis-backed (survives cold starts / spans instances), unlike the
  // per-instance in-memory checkRateLimit.
  const rateLimitResult = await oauthTokenRateLimiter.checkRateLimitAsync(req)
  const rateLimitHeaders = createRateLimitHeaders(rateLimitResult)

  if (!rateLimitResult.allowed) {
    return NextResponse.json(
      {
        error: 'rate_limit_exceeded',
        error_description: 'Too many token requests. Please try again later.',
      },
      {
        status: 429,
        headers: {
          ...rateLimitHeaders,
          'Retry-After': Math.ceil((rateLimitResult.resetTime - Date.now()) / 1000).toString(),
        },
      }
    )
  }

  try {
    if (!params) return oauthError('invalid_request', 'Request body could not be read')

    const grantType = params.grant_type
    if (!grantType) {
      return oauthError('invalid_request', 'Missing grant_type parameter')
    }

    // Handle client credentials flow
    if (grantType === 'client_credentials') {
      return await handleClientCredentialsFlow(params)
    }

    // Handle authorization code flow
    if (grantType === 'authorization_code') {
      return await handleAuthorizationCodeFlow(params)
    }

    // Handle refresh token flow
    if (grantType === 'refresh_token') {
      return await handleRefreshTokenFlow(params)
    }

    return oauthError('unsupported_grant_type', `Grant type '${grantType}' is not supported`)
  } catch (error) {
    log.error({ err: error }, 'OAuth token endpoint error')
    return oauthError('server_error', 'An internal error occurred', 500)
  }
}

const DEVICE_POLL_ERRORS: Record<DevicePollError, string> = {
  authorization_pending: 'The person has not approved this sign-in yet',
  slow_down: 'Polling too fast; wait for the interval between requests',
  access_denied: 'The person refused this sign-in',
  expired_token: 'The code has expired; start again',
  invalid_grant: 'Invalid or already used device code',
}

/**
 * Device Code Flow (RFC 8628, ADEV-1618)
 * Used by: MCP clients whose browser is on another device
 */
async function handleDeviceCodeFlow(
  req: NextRequest,
  params: Record<string, string>,
): Promise<NextResponse> {
  const pollError = (error: DevicePollError) => oauthError(error, DEVICE_POLL_ERRORS[error])
  try {
    // Answered as slow_down, the one refusal a polling client knows to wait out.
    const limit = await devicePollRateLimiter.checkRateLimitAsync(req)
    if (!limit.allowed) return pollError('slow_down')

    const { device_code, client_id, client_secret } = params
    if (!device_code || !client_id) {
      return oauthError('invalid_request', 'Missing required parameters')
    }

    const client = await validateOAuthClient(client_id, client_secret)
    if (!client) {
      return oauthError('invalid_client', 'Invalid client credentials', 401)
    }
    if (!supportsGrantType(client.grantTypes, DEVICE_CODE_GRANT)) {
      return oauthError('unauthorized_client', 'Client not authorized for the device_code grant')
    }

    const result = await redeemDeviceCode(device_code, client.id)
    if (!result.ok) return pollError(result.error)

    return NextResponse.json(
      {
        access_token: result.tokens.accessToken,
        refresh_token: result.tokens.refreshToken,
        token_type: result.tokens.tokenType,
        expires_in: result.tokens.expiresIn,
        scope: result.tokens.scope,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (error) {
    log.error({ err: error }, 'OAuth device code error')
    return oauthError('server_error', 'An internal error occurred', 500)
  }
}

/**
 * Client Credentials Flow
 * Used by: iOS app, server-to-server integrations
 */
async function handleClientCredentialsFlow(
  params: Record<string, string>
): Promise<NextResponse> {
  const { client_id, client_secret, scope } = params

  if (!client_id || !client_secret) {
    return oauthError('invalid_request', 'Missing client_id or client_secret')
  }

  // Validate client credentials
  const client = await validateClientCredentials(client_id, client_secret)
  if (!client) {
    return oauthError('invalid_client', 'Invalid client credentials', 401)
  }

  // Check if client supports this grant type
  if (!supportsGrantType(client.grantTypes, 'client_credentials')) {
    return oauthError(
      'unauthorized_client',
      'Client not authorized for client_credentials grant'
    )
  }

  // Bring the client up to date with its scope group BEFORE deciding what it
  // may have (task 9ebfaba7). This is what makes an EXISTING connection catch
  // up: adding a scope to SCOPE_GROUPS reaches it on its next token request,
  // rather than needing a hand-written UPDATE against production.
  //
  // A no-op for any client without a recorded group, which is all of them
  // until something marks one.
  const reconciled = await reconcileClientScopes(client.id)
  const grantableScopes = reconciled.changed
    ? [...client.scopes, ...reconciled.added]
    : client.scopes

  // Parse and validate requested scopes
  const requestedScopes = scope ? parseScopeString(scope) : grantableScopes
  const allowedScopes = requestedScopes.filter(s => grantableScopes.includes(s))

  if (allowedScopes.length === 0) {
    return oauthError('invalid_scope', 'No valid scopes requested')
  }

  // Generate access token
  const tokenResponse = await generateAccessToken(
    client.id,
    client.userId,
    allowedScopes
  )

  return NextResponse.json({
    access_token: tokenResponse.accessToken,
    token_type: tokenResponse.tokenType,
    expires_in: tokenResponse.expiresIn,
    scope: tokenResponse.scope,
  })
}

/**
 * Authorization Code Flow
 * Used by: Third-party integrations, web apps
 */
async function handleAuthorizationCodeFlow(
  params: Record<string, string>
): Promise<NextResponse> {
  const {
    code,
    client_id,
    client_secret,
    redirect_uri,
    code_verifier,
  } = params

  if (!code || !client_id || !redirect_uri) {
    return oauthError('invalid_request', 'Missing required parameters')
  }

  const client = await validateOAuthClient(client_id, client_secret)
  if (!client) {
    return oauthError('invalid_client', 'Invalid client credentials', 401)
  }

  // Check if client supports this grant type
  if (!supportsGrantType(client.grantTypes, 'authorization_code')) {
    return oauthError(
      'unauthorized_client',
      'Client not authorized for authorization_code grant'
    )
  }

  // Validate redirect URI
  if (!validateRedirectUri(client.redirectUris, redirect_uri)) {
    return oauthError('invalid_grant', 'Invalid redirect_uri')
  }

  // Exchange code for tokens
  const tokenResponse = await exchangeAuthorizationCode(
    code,
    client.id,
    redirect_uri,
    code_verifier,
  )

  if (!tokenResponse) {
    return oauthError(
      'invalid_grant',
      'Invalid or expired authorization code'
    )
  }

  return NextResponse.json({
    access_token: tokenResponse.accessToken,
    refresh_token: tokenResponse.refreshToken,
    token_type: tokenResponse.tokenType,
    expires_in: tokenResponse.expiresIn,
    scope: tokenResponse.scope,
  })
}

/**
 * Refresh Token Flow
 * Used to refresh expired access tokens
 */
async function handleRefreshTokenFlow(
  params: Record<string, string>
): Promise<NextResponse> {
  const { refresh_token, client_id, client_secret } = params

  if (!refresh_token || !client_id) {
    return oauthError('invalid_request', 'Missing required parameters')
  }

  // Validate client credentials
  const client = await validateOAuthClient(client_id, client_secret)
  if (!client) {
    return oauthError('invalid_client', 'Invalid client credentials', 401)
  }

  // Check if client supports this grant type
  if (!supportsGrantType(client.grantTypes, 'refresh_token')) {
    return oauthError(
      'unauthorized_client',
      'Client not authorized for refresh_token grant'
    )
  }

  // Refresh the access token
  const tokenResponse = await refreshAccessToken(refresh_token, client.id)

  if (!tokenResponse) {
    return oauthError(
      'invalid_grant',
      'Invalid or expired refresh token'
    )
  }

  return NextResponse.json({
    access_token: tokenResponse.accessToken,
    refresh_token: tokenResponse.refreshToken,
    token_type: tokenResponse.tokenType,
    expires_in: tokenResponse.expiresIn,
    scope: tokenResponse.scope,
  })
}
