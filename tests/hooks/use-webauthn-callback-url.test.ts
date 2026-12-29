/**
 * Regression for ADEV-1463: a passkey sign-in went to `/` whatever page asked for it, so connecting
 * an app, a task link or an invitation was lost. The destination is an open-redirect boundary.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useWebAuthn } from '@/hooks/use-webauthn'
import { BRAND } from '@/lib/brand/config'

vi.mock('@simplewebauthn/browser', () => ({
  startAuthentication: vi.fn(async () => ({ id: 'credential' })),
  startRegistration: vi.fn(async () => ({ id: 'credential' })),
}))
vi.mock('@/lib/i18n/client', () => {
  const t = (key: string) => key
  return { useTranslations: () => ({ t }) }
})

const ORIGIN = 'https://tasks.partner.example'
const HOME = `${ORIGIN}/`
const AUTHORIZE =
  '/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fapp.example%2Fcb%3Fx%3D1%26y%3D2&scope=tasks%3Aread+tasks%3Awrite&state=s%2B1&code_challenge=c-_~&code_challenge_method=S256'

const realLocation = window.location
let destination: string | null

function openSignIn(callbackUrl?: string) {
  const search = callbackUrl === undefined ? '' : `?callbackUrl=${encodeURIComponent(callbackUrl)}`
  const location = {
    origin: ORIGIN,
    search,
    get href() {
      return `${ORIGIN}/auth/signin${search}`
    },
    set href(to: string) {
      // What the browser would open.
      destination = new URL(to, ORIGIN).href
    },
  }
  Object.defineProperty(window, 'location', { configurable: true, value: location })
}

function stubServer(registerVerify: object = {}) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    Response.json(
      url.endsWith('/options') ? { options: {}, sessionId: 's1' }
        : url.includes('/register/') ? registerVerify
          : { user: { id: 'u1' } },
    )))
}

async function run(action: (hook: ReturnType<typeof useWebAuthn>) => Promise<{ success: boolean }>) {
  const { result } = renderHook(() => useWebAuthn())
  await waitFor(() => expect(result.current.isSupported).toBe(true))
  await act(async () => {
    expect((await action(result.current)).success).toBe(true)
  })
}

const signIn = () => run((hook) => hook.authenticateWithPasskey())
const register = () => run((hook) => hook.registerPasskey('a@example.test'))

describe('ADEV-1463: a passkey sign-in returns to the page that asked for it', () => {
  beforeEach(() => {
    destination = null
    vi.stubGlobal('PublicKeyCredential', class {})
    stubServer()
  })

  afterEach(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
    vi.unstubAllGlobals()
  })

  it('returns to a relative /oauth/authorize with every parameter intact', async () => {
    openSignIn(AUTHORIZE)
    await signIn()
    expect(destination).toBe(`${ORIGIN}${AUTHORIZE}`)
  })

  it('returns there after signing up', async () => {
    stubServer({ isNewUser: true })
    openSignIn(AUTHORIZE)
    await register()
    expect(destination).toBe(`${ORIGIN}${AUTHORIZE}`)
  })

  it('returns there when signing up finds an account and signs in instead', async () => {
    stubServer({ existingUser: true, email: 'a@example.test' })
    openSignIn(AUTHORIZE)
    await register()
    expect(destination).toBe(`${ORIGIN}${AUTHORIZE}`)
  })

  it.each([
    ['an absolute invitation link on this site', `${ORIGIN}/invite/token-1`],
    ['a preview on the brand domain, as Google sign-in does', `https://feature-x.${BRAND.domain}/`],
  ])('returns to %s', async (_label, callbackUrl) => {
    openSignIn(callbackUrl)
    await signIn()
    expect(destination).toBe(callbackUrl)
  })

  it.each([
    ['another site', 'https://evil.test/phish'],
    ['a lookalike host', `${ORIGIN}.evil.test/`],
    ['a userinfo trick', `${ORIGIN}@evil.test/`],
    ['a protocol-relative URL', '//evil.test'],
    ['a backslash protocol-relative URL', '/\\evil.test'],
    ['a tab hidden in the slashes', '/\t/evil.test'],
    ['javascript:', 'javascript:alert(1)'],
    ['a blob: URL that carries this origin', `blob:${ORIGIN}/id`],
    ['an unparsable URL', 'https://'],
    ['an empty value', ''],
  ])('goes home instead of to %s', async (_label, callbackUrl) => {
    openSignIn(callbackUrl)
    await signIn()
    expect(destination).toBe(HOME)
  })

  it('stays on this site when a dot segment hides a protocol-relative path', async () => {
    openSignIn('/.//evil.test')
    await signIn()
    expect(new URL(destination!).origin).toBe(ORIGIN)
  })

  it('goes home with no callbackUrl', async () => {
    openSignIn()
    await signIn()
    expect(destination).toBe(HOME)
  })

  it('does not leave the page when a signed-in person adds a passkey', async () => {
    stubServer({ user: { id: 'u1' } })
    openSignIn(AUTHORIZE)
    await register()
    expect(destination).toBeNull()
  })
})
