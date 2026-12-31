/**
 * POST /api/v1/oauth/device — device authorization endpoint (RFC 8628 §3.1, ADEV-1618)
 *
 * A client whose browser is on another device asks for a short code here, shows
 * it, and polls /api/v1/oauth/token. Nobody is signed in yet, so the account's
 * switch is checked when the code is approved, not here.
 */

import { NextResponse, type NextRequest } from 'next/server'
import { capabilityGate } from '@/lib/brand/capabilities'
import { createLogger } from '@/lib/logger'
import {
  DEVICE_CODE_LIFETIME_SECONDS,
  DEVICE_POLL_INTERVAL_SECONDS,
  startDeviceAuthorization,
} from '@/lib/oauth/device-authorization'
import { DEVICE_CODE_GRANT } from '@/lib/oauth/device-grant'
import { resolveDiscoveryBaseUrl } from '@/lib/oauth/discovery-base-url'
import { OAuthAuthorizationError, resolveRequestedScopes } from '@/lib/oauth/oauth-authorization'
import { supportsGrantType, validateOAuthClient } from '@/lib/oauth/oauth-client-manager'
import { oauthError, parseOAuthBody } from '@/lib/oauth/oauth-http'
import { deviceAuthorizationRateLimiter } from '@/lib/rate-limiter'

const log = createLogger('v1.oauth.device')

export async function POST(req: NextRequest) {
  const blocked = capabilityGate('integrationMcp')
  if (blocked) return blocked

  const limit = await deviceAuthorizationRateLimiter.checkRateLimitAsync(req)
  if (!limit.allowed) {
    return oauthError('rate_limit_exceeded', 'Too many sign-in requests. Please try again later.', 429)
  }

  try {
    const params = await parseOAuthBody(req)
    if (!params.client_id) return oauthError('invalid_request', 'Missing client_id')

    const client = await validateOAuthClient(params.client_id, params.client_secret)
    if (!client) return oauthError('invalid_client', 'Invalid client credentials', 401)
    if (!supportsGrantType(client.grantTypes, DEVICE_CODE_GRANT)) {
      return oauthError('unauthorized_client', 'Client not authorized for the device_code grant')
    }

    const scopes = resolveRequestedScopes(client.scopes, params.scope)
    const { deviceCode, userCode } = await startDeviceAuthorization(client.id, scopes)

    return NextResponse.json(
      {
        device_code: deviceCode,
        user_code: userCode,
        // No verification_uri_complete: see lib/oauth/device-authorization.ts.
        verification_uri: `${await resolveDiscoveryBaseUrl()}/oauth/device`,
        expires_in: DEVICE_CODE_LIFETIME_SECONDS,
        interval: DEVICE_POLL_INTERVAL_SECONDS,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (error) {
    if (error instanceof OAuthAuthorizationError) return oauthError(error.code, error.message, error.status)
    log.error({ err: error }, 'Device authorization endpoint error')
    return oauthError('server_error', 'An internal error occurred', 500)
  }
}
