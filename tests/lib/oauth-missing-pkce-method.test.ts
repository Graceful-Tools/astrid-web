import { beforeEach, describe, expect, it, vi } from 'vitest'
import { row } from '../fixtures/prisma-rows'
import { mockPrisma } from '../setup'

const logged = vi.hoisted(() => ({ warn: vi.fn() }))
vi.mock('@/lib/logger', () => {
  const logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: logged.warn, error: vi.fn() }
  return { createLogger: () => logger, default: logger }
})

import {
  createAuthorizationRedirect,
  validateAuthorizationRequest,
} from '@/lib/oauth/oauth-authorization'
import { exchangeAuthorizationCode } from '@/lib/oauth/oauth-token-manager'

const VERIFIER = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~'
const CHALLENGE = 'ImpiCd8pp4MveCNnbIS7-GXEtB0xF5HMIDoWqvGA5ig'
const REDIRECT_URI = 'https://vscode.dev/redirect'
const STATE = 'state-that-must-stay-private'

function request(overrides: Record<string, string | undefined> = {}) {
  return validateAuthorizationRequest({
    clientId: 'astrid_client_dynamic',
    redirectUri: REDIRECT_URI,
    responseType: 'code',
    state: STATE,
    codeChallenge: CHALLENGE,
    ...overrides,
  })
}

function useClient(tokenEndpointAuthMethod: string) {
  mockPrisma.oAuthClient.findFirst.mockResolvedValue(row({
    id: 'db-client',
    clientId: 'astrid_client_dynamic',
    tokenEndpointAuthMethod,
    name: 'GitHub Copilot',
    description: null,
    redirectUris: [REDIRECT_URI],
    grantTypes: ['authorization_code', 'refresh_token'],
    scopes: ['tasks:read'],
    user: null,
  }))
}

describe('a client that leaves out code_challenge_method (ADEV-1462)', () => {
  beforeEach(() => {
    logged.warn.mockClear()
    useClient('none')
  })

  it.each(['none', 'client_secret_post'])(
    'treats a missing or empty method as S256 for a %s client',
    async (authMethod) => {
      useClient(authMethod)
      for (const codeChallengeMethod of [undefined, '']) {
        await expect(request({ codeChallengeMethod })).resolves.toEqual(
          expect.objectContaining({ codeChallenge: CHALLENGE, codeChallengeMethod: 'S256' }),
        )
      }
      expect(logged.warn).not.toHaveBeenCalled()
    },
  )

  it('stores S256, so the exchange takes the right verifier and refuses the others', async () => {
    mockPrisma.oAuthAuthorizationCode.create.mockResolvedValue(row({ id: 'code-row' }))
    mockPrisma.oAuthToken.create.mockResolvedValue(row({ id: 'token-row' }))
    mockPrisma.oAuthAuthorizationCode.update.mockClear()

    const { code } = await createAuthorizationRedirect('user-1', await request())
    const stored = mockPrisma.oAuthAuthorizationCode.create.mock.lastCall![0].data
    expect(stored).toEqual(expect.objectContaining({
      codeChallenge: CHALLENGE,
      codeChallengeMethod: 'S256',
    }))
    mockPrisma.oAuthAuthorizationCode.findFirst.mockResolvedValue(
      row({ id: 'code-row', usedAt: null, createdAt: new Date(), ...stored }),
    )

    // CHALLENGE as its own verifier is what a client that really meant `plain` would send.
    for (const verifier of [`${VERIFIER}wrong`, CHALLENGE, undefined]) {
      await expect(
        exchangeAuthorizationCode(code, 'db-client', REDIRECT_URI, verifier),
      ).resolves.toBeNull()
    }
    expect(mockPrisma.oAuthAuthorizationCode.update).not.toHaveBeenCalled()

    await expect(
      exchangeAuthorizationCode(code, 'db-client', REDIRECT_URI, VERIFIER),
    ).resolves.toEqual(expect.objectContaining({ tokenType: 'Bearer' }))
  })

  it.each(['none', 'client_secret_post'])(
    'still refuses an explicit method other than S256 for a %s client',
    async (authMethod) => {
      useClient(authMethod)
      for (const codeChallengeMethod of ['plain', 's256', 'S512']) {
        await expect(request({ codeChallengeMethod })).rejects.toThrow(/S256/)
      }
    },
  )

  it.each(['none', 'client_secret_post'])(
    'refuses a missing method when the challenge is not a SHA-256 value, for a %s client',
    async (authMethod) => {
      useClient(authMethod)
      for (const codeChallenge of [VERIFIER, 'short', `${CHALLENGE.slice(0, 42)}=`]) {
        await expect(request({ codeChallenge })).rejects.toThrow(/S256/)
      }
    },
  )

  it('logs what a refused client sent, without the challenge or state', async () => {
    await expect(request({ codeChallengeMethod: 'plain' })).rejects.toThrow()

    expect(logged.warn).toHaveBeenCalledTimes(1)
    expect(logged.warn.mock.calls[0][0]).toEqual({
      codeChallengeMethod: 'plain',
      clientName: 'GitHub Copilot',
      redirectHost: 'vscode.dev',
    })
    const line = JSON.stringify(logged.warn.mock.calls)
    expect(line).not.toContain(CHALLENGE)
    expect(line).not.toContain(STATE)
  })

  it('does not log a challenge that was sent in the method field', async () => {
    await expect(request({ codeChallengeMethod: CHALLENGE })).rejects.toThrow()

    expect(logged.warn).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(logged.warn.mock.calls)).not.toContain(CHALLENGE)
  })
})
