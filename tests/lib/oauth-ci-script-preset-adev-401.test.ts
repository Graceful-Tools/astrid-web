import { describe, it, expect } from 'vitest'
import { SCOPE_GROUPS } from '@/lib/oauth/oauth-scopes'
import {
  clientCredentialsCurl,
  grantTypesForRedirectUris,
} from '@/lib/oauth/oauth-client-presets'

describe('ADEV-401: CI / script client preset', () => {
  it('ci_script group is the five scopes a CI job needs', () => {
    expect([...SCOPE_GROUPS.ci_script].sort()).toEqual([
      'attachments:read',
      'comments:read',
      'comments:write',
      'tasks:read',
      'tasks:write',
    ])
  })

  it('ci_script group is narrower than ai_agent', () => {
    for (const scope of SCOPE_GROUPS.ci_script) {
      expect(SCOPE_GROUPS.ai_agent).toContain(scope)
    }
  })

  it('a client with no redirect URI is client_credentials only', () => {
    expect(grantTypesForRedirectUris([])).toEqual(['client_credentials'])
  })

  it('a redirect URI adds authorization_code and refresh_token', () => {
    expect(grantTypesForRedirectUris(['https://example.com/cb'])).toEqual([
      'client_credentials',
      'authorization_code',
      'refresh_token',
    ])
  })

  it('the curl exchanges the secret at the token endpoint and never embeds it', () => {
    const curl = clientCredentialsCurl('https://app.example.com', 'abc')
    expect(curl).toContain('https://app.example.com/api/v1/oauth/token')
    expect(curl).toContain('grant_type=client_credentials')
    expect(curl).toContain('client_id=abc')
    expect(curl).toContain('$ASTRID_CLIENT_SECRET')
  })
})
