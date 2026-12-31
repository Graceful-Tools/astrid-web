/**
 * ADEV-1618: what a client can ask for, and who may turn short-code sign-in on.
 * The flow itself is tests/integration/postgres/device-sign-in-adev-1618.test.ts.
 */
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPrisma } from '../setup'
import { row } from '../fixtures/prisma-rows'

vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: 'astrid.example.test' }) }))
const authenticateAPI = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/api-auth-middleware')>(),
  authenticateAPI,
}))

import { GET as discovery } from '@/app/.well-known/oauth-authorization-server/route'
import { GET, PUT } from '@/app/api/v1/users/me/device-sign-in/route'
import { DEVICE_CODE_GRANT } from '@/lib/oauth/device-grant'
import { validatePublicClientRegistration } from '@/lib/oauth/oauth-client-manager'

describe('ADEV-1618: a client can find and ask for the grant', () => {
  it('advertises the endpoint and the grant', async () => {
    const metadata = await (await discovery()).json()
    expect(metadata.device_authorization_endpoint).toBe(`${metadata.issuer}/api/v1/oauth/device`)
    expect(metadata.grant_types_supported).toContain(DEVICE_CODE_GRANT)
  })

  it('registers it beside the browser sign-in, as VS Code asks', () => {
    expect(validatePublicClientRegistration({
      redirect_uris: ['http://127.0.0.1/'],
      grant_types: ['authorization_code', 'refresh_token', DEVICE_CODE_GRANT],
      response_types: ['code'],
    }).grantTypes).toEqual(['authorization_code', 'refresh_token', DEVICE_CODE_GRANT])
  })

  it('registers it alone, without a redirect address', () => {
    expect(validatePublicClientRegistration({ grant_types: [DEVICE_CODE_GRANT], response_types: [] }))
      .toMatchObject({ redirectUris: [], grantTypes: ['refresh_token', DEVICE_CODE_GRANT] })
  })

  it('leaves it out unless asked, and still wants a redirect for the browser sign-in', () => {
    expect(validatePublicClientRegistration({ redirect_uris: ['http://127.0.0.1/'] }).grantTypes)
      .toEqual(['authorization_code', 'refresh_token'])
    expect(() => validatePublicClientRegistration({ grant_types: ['authorization_code', DEVICE_CODE_GRANT] }))
      .toThrow(/redirect/)
    expect(() => validatePublicClientRegistration({ redirect_uris: ['http://127.0.0.1/'], grant_types: ['refresh_token'] }))
      .toThrow(/grants/)
    expect(() => validatePublicClientRegistration({ grant_types: [DEVICE_CODE_GRANT, 'client_credentials'] }))
      .toThrow(/grants/)
  })
})

describe('/api/v1/users/me/device-sign-in (ADEV-1618)', () => {
  const url = 'http://localhost/api/v1/users/me/device-sign-in'
  const put = (body: unknown) =>
    PUT(new NextRequest(url, { method: 'PUT', body: JSON.stringify(body) }), undefined as never)
  const signedInBy = (source: string) => authenticateAPI.mockResolvedValue({
    userId: 'user-1', source, scopes: ['*'], isAIAgent: false, user: { id: 'user-1', email: 'a@example.test' },
  })

  beforeEach(() => {
    mockPrisma.user.update.mockClear()
    mockPrisma.user.update.mockResolvedValue(row({ id: 'user-1' }))
    Object.assign(mockPrisma, {
      oAuthDeviceCode: { updateMany: vi.fn(async () => ({ count: 0 })) },
      $transaction: async (work: (tx: unknown) => unknown) => work(mockPrisma),
    })
  })

  it('reads off for an account that never turned it on', async () => {
    signedInBy('session')
    mockPrisma.user.findUnique.mockResolvedValue(row({ deviceSignInUntil: null }))
    const response = await GET(new NextRequest(url), undefined as never)
    expect(await response.json()).toMatchObject({ enabled: false, enabledUntil: null })
  })

  it('turns on for an hour, and off', async () => {
    signedInBy('session')
    const before = Date.now()
    const { enabled, enabledUntil } = await (await put({ enabled: true })).json()
    expect(enabled).toBe(true)
    const minutes = (new Date(enabledUntil).getTime() - before) / 60_000
    expect(Math.round(minutes)).toBe(60)
    expect(await (await put({ enabled: false })).json()).toMatchObject({ enabled: false, enabledUntil: null })
  })

  it.each(['oauth', 'legacy_mcp'])('an app (%s) cannot turn it on', async source => {
    signedInBy(source)
    expect((await put({ enabled: true })).status).toBe(403)
    expect(mockPrisma.user.update).not.toHaveBeenCalled()
  })

  it('refuses anything but true or false', async () => {
    signedInBy('session')
    expect((await put({ enabled: 'yes' })).status).toBe(400)
    expect(mockPrisma.user.update).not.toHaveBeenCalled()
  })
})
