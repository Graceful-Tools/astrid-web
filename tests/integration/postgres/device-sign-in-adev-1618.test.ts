/**
 * ADEV-1618: signing in with a short code (RFC 8628).
 *
 * Real rows, because the guarantees are conditional updates: a code is answered
 * once, spent once and polled at a pace whatever arrives together.
 */
import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

const session = vi.hoisted(() => ({ user: null as null | { id: string; email: string } }))
vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => (session.user ? { user: session.user } : null)),
}))

vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: 'astrid.example.test' }) }))

const GRANT ='urn:ietf:params:oauth:grant-type:device_code'
const NOW = new Date('2026-12-31T12:00:00Z')
const prefix = runPrefix('devicesignin')

let prisma: PrismaClient
let device: typeof import('@/lib/oauth/device-authorization')
let submit: typeof import('@/app/[locale]/oauth/device/actions').submitDeviceSignIn
let me: { id: string; email: string }
let app: { id: string; clientId: string }
let otherApp: { id: string; clientId: string }
let people = 0

const wait = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000)

async function person() {
  return prisma.user.create({
    data: buildUserCreate({ email: `${prefix}-${people++}@example.test` }),
    select: { id: true, email: true },
  })
}

const newApp = (name: string, grantTypes = ['authorization_code', 'refresh_token', GRANT]) =>
  prisma.oAuthClient.create({
    data: {
      clientId: `${prefix}-${name}`, name: 'GitHub Copilot', tokenEndpointAuthMethod: 'none',
      grantTypes, scopes: ['tasks:read', 'tasks:write'],
    },
    select: { id: true, clientId: true },
  })

async function post(route: 'device' | 'token', form: Record<string, string>) {
  const { POST } = route === 'device'
    ? await import('@/app/api/v1/oauth/device/route')
    : await import('@/app/api/v1/oauth/token/route')
  const response = await POST(new NextRequest(`http://localhost/api/v1/oauth/${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  }))
  return { status: response.status, body: await response.json() }
}

const start = () => device.startDeviceAuthorization(app.id, ['tasks:read'])
/** One poll, an interval after the last. */
async function poll(deviceCode: string, client = app) {
  wait(5)
  return post('token', { grant_type: GRANT, device_code: deviceCode, client_id: client.clientId })
}
/** What the page sends. */
function page(fields: Record<string, string>) {
  const form = new FormData()
  for (const [name, value] of Object.entries(fields)) form.set(name, value)
  return submit({ view: 'enter' }, form)
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  prisma = await connectAppPrisma()
  device = await import('@/lib/oauth/device-authorization')
  submit = (await import('@/app/[locale]/oauth/device/actions')).submitDeviceSignIn
  app = await newApp('app')
  otherApp = await newApp('other-app')
})

beforeEach(async () => {
  // A new account each time: the switch and the guess limit are both per account.
  me = await person()
  session.user = me
})

afterAll(async () => {
  vi.useRealTimers()
  if (!prisma) return
  await prisma.oAuthClient.deleteMany({ where: { clientId: { startsWith: prefix } } })
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('ADEV-1618: a sign-in approved with a short code', () => {
  it('gives the app tokens for the person who approved, with the scopes shown', async () => {
    const asked = await post('device', { client_id: app.clientId, scope: 'tasks:read' })
    expect(asked).toMatchObject({ status: 200, body: { expires_in: 600, interval: 5 } })
    expect(asked.body.user_code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/)
    expect(asked.body.verification_uri).toMatch(/\/oauth\/device$/)
    // A link carrying the code would make approving a stranger's sign-in one tap.
    expect(asked.body).not.toHaveProperty('verification_uri_complete')
    expect(await poll(asked.body.device_code)).toMatchObject({ status: 400, body: { error: 'authorization_pending' } })

    await device.setDeviceSignIn(me.id, true)
    // Typed by hand: lower case, a space for the dash.
    const typed = asked.body.user_code.toLowerCase().replace('-', ' ')
    expect(await page({ user_code: typed })).toMatchObject({
      view: 'review',
      details: { client: { name: 'GitHub Copilot' }, scopes: ['tasks:read'], account: me.email },
    })
    expect(await page({ user_code: typed, decision: 'approve' })).toEqual({ view: 'approved', clientName: 'GitHub Copilot' })

    const granted = await poll(asked.body.device_code)
    expect(granted).toMatchObject({ status: 200, body: { token_type: 'Bearer', expires_in: 3600, scope: 'tasks:read' } })
    const { validateAccessToken } = await import('@/lib/oauth/oauth-token-manager')
    expect(await validateAccessToken(granted.body.access_token)).toMatchObject({ userId: me.id, scopes: ['tasks:read'], agentUser: null })
    expect(granted.body.refresh_token).toBeTruthy()
  })

  it('signs the app in as its own agent only when the person chose that', async () => {
    await device.setDeviceSignIn(me.id, true)
    const { userCode, deviceCode } = await start()
    expect(await page({ user_code: userCode })).toMatchObject({ agent: expect.stringMatching(/^copilot@/) })
    await page({ user_code: userCode, decision: 'approve_agent' })
    await poll(deviceCode)
    expect(await prisma.oAuthToken.findFirst({ where: { userId: me.id } })).toMatchObject({ agentMailbox: 'copilot' })
  })

  it('stores neither code in the clear', async () => {
    const { userCode, deviceCode } = await start()
    const stored = JSON.stringify(await prisma.oAuthDeviceCode.findMany({ where: { clientId: app.id } }))
    expect(stored).not.toContain(deviceCode)
    expect(stored).not.toContain(userCode)
    expect(stored).not.toContain(userCode.replace('-', ''))
  })

  it('a refusal reaches the app and cannot be turned into an approval', async () => {
    await device.setDeviceSignIn(me.id, true)
    const { userCode, deviceCode } = await start()
    expect(await page({ user_code: userCode, decision: 'deny' })).toMatchObject({ view: 'denied' })
    expect(await page({ user_code: userCode, decision: 'approve' })).toEqual({ view: 'enter', error: 'invalidCode' })
    expect(await poll(deviceCode)).toMatchObject({ status: 400, body: { error: 'access_denied' } })
  })

  it('an expired code can be neither approved nor redeemed', async () => {
    const pending = await start()
    const approved = await start()
    await device.setDeviceSignIn(me.id, true)
    await page({ user_code: approved.userCode, decision: 'approve' })
    wait(601)
    expect(await page({ user_code: pending.userCode, decision: 'approve' })).toEqual({ view: 'enter', error: 'invalidCode' })
    expect(await poll(pending.deviceCode)).toMatchObject({ body: { error: 'expired_token' } })
    expect(await poll(approved.deviceCode)).toMatchObject({ body: { error: 'expired_token' } })
  })

  it('a code works once, also when two polls arrive together', async () => {
    await device.setDeviceSignIn(me.id, true)
    const { userCode, deviceCode } = await start()
    await page({ user_code: userCode, decision: 'approve' })
    const both = await Promise.all([
      device.redeemDeviceCode(deviceCode, app.id),
      device.redeemDeviceCode(deviceCode, app.id),
    ])
    expect(both.filter(result => result.ok)).toHaveLength(1)
    expect(await prisma.oAuthToken.count({ where: { userId: me.id } })).toBe(1)
    expect(await poll(deviceCode)).toMatchObject({ body: { error: 'invalid_grant' } })
    expect(await page({ user_code: userCode })).toEqual({ view: 'enter', error: 'invalidCode' })
  })

  it('a code works only for the app that asked', async () => {
    await device.setDeviceSignIn(me.id, true)
    const { userCode, deviceCode } = await start()
    await page({ user_code: userCode, decision: 'approve' })
    expect(await poll(deviceCode, otherApp)).toMatchObject({ status: 400, body: { error: 'invalid_grant' } })
    expect(await poll(deviceCode)).toMatchObject({ status: 200 })
  })

  it('polling too fast is told to slow down, and the advertised pace is always enough', async () => {
    const { deviceCode } = await start()
    const again = () => post('token', { grant_type: GRANT, device_code: deviceCode, client_id: app.clientId })
    expect((await again()).body.error).toBe('authorization_pending')
    wait(2)
    expect((await again()).body.error).toBe('slow_down')
    // VS Code goes back to the first interval after one slow_down.
    for (let i = 0; i < 3; i++) expect((await poll(deviceCode)).body.error).toBe('authorization_pending')
  })

  it('stops an account that keeps guessing, even once it guesses right', async () => {
    await device.setDeviceSignIn(me.id, true)
    const { userCode } = await start()
    let last = await page({ user_code: 'BBBB-BBBB' })
    expect(last).toEqual({ view: 'enter', error: 'invalidCode' })
    // Alternate the two steps: answering a guessed code counts as well.
    for (let i = 0; i < 12; i++) last = await page({ user_code: 'BBBB-BBBB', ...(i % 2 ? { decision: 'approve' } : {}) })
    expect(last).toEqual({ view: 'enter', error: 'tooManyAttempts' })
    expect(await page({ user_code: userCode, decision: 'approve' })).toEqual({ view: 'enter', error: 'tooManyAttempts' })
  })

  it('refuses an app that did not register for it, and scopes it does not hold', async () => {
    const browserOnly = await newApp('browser-only', ['authorization_code', 'refresh_token'])
    expect(await post('device', { client_id: browserOnly.clientId })).toMatchObject({ status: 400, body: { error: 'unauthorized_client' } })
    expect(await post('device', { client_id: 'nobody' })).toMatchObject({ status: 401, body: { error: 'invalid_client' } })
    expect(await post('device', { client_id: app.clientId, scope: 'lists:write' })).toMatchObject({ body: { error: 'invalid_scope' } })
  })
})

describe('ADEV-1618: the account switch', () => {
  it('is off by default, and then nothing is approved, page or no page', async () => {
    const { userCode, deviceCode } = await start()
    expect(await device.getDeviceSignInUntil(me.id)).toBeNull()
    expect(await page({ user_code: userCode })).toEqual({ view: 'off' })
    // Straight to the answer, as a request that skips the page would.
    expect(await page({ user_code: userCode, decision: 'approve' })).toEqual({ view: 'off' })
    // A wrong code reads the same, and the app learns nothing.
    expect(await page({ user_code: 'BBBB-BBBB' })).toEqual({ view: 'off' })
    expect(await poll(deviceCode)).toMatchObject({ body: { error: 'authorization_pending' } })
  })

  it('refuses a code when switched off between opening the page and approving', async () => {
    await device.setDeviceSignIn(me.id, true)
    const { userCode, deviceCode } = await start()
    expect(await page({ user_code: userCode })).toMatchObject({ view: 'review' })
    await device.setDeviceSignIn(me.id, false)
    expect(await page({ user_code: userCode, decision: 'approve' })).toEqual({ view: 'off' })
    expect(await poll(deviceCode)).toMatchObject({ body: { error: 'authorization_pending' } })
  })

  it('switching off calls back an approval the app has not collected', async () => {
    await device.setDeviceSignIn(me.id, true)
    const { userCode, deviceCode } = await start()
    await page({ user_code: userCode, decision: 'approve' })
    await device.setDeviceSignIn(me.id, false)
    expect(await poll(deviceCode)).toMatchObject({ body: { error: 'access_denied' } })
    expect(await prisma.oAuthToken.count({ where: { userId: me.id } })).toBe(0)
  })

  it('an approval and a switch-off arriving together never leave a usable code', async () => {
    for (let i = 0; i < 5; i++) {
      await device.setDeviceSignIn(me.id, true)
      const { userCode, deviceCode } = await start()
      await Promise.all([
        device.decideDeviceSignIn(me.id, userCode, 'approve'),
        device.setDeviceSignIn(me.id, false),
      ])
      expect((await poll(deviceCode)).status).toBe(400)
    }
  })

  it('turns itself off after an hour', async () => {
    await device.setDeviceSignIn(me.id, true)
    wait(59 * 60)
    expect(await device.getDeviceSignInUntil(me.id)).not.toBeNull()
    wait(60)
    const { userCode } = await start()
    expect(await page({ user_code: userCode, decision: 'approve' })).toEqual({ view: 'off' })
  })

  it('leaves apps that already signed in connected', async () => {
    await device.setDeviceSignIn(me.id, true)
    const { userCode, deviceCode } = await start()
    await page({ user_code: userCode, decision: 'approve' })
    const { body } = await poll(deviceCode)
    await device.setDeviceSignIn(me.id, false)

    const { validateAccessToken } = await import('@/lib/oauth/oauth-token-manager')
    expect(await validateAccessToken(body.access_token)).toMatchObject({ userId: me.id })
    expect(await post('token', { grant_type: 'refresh_token', refresh_token: body.refresh_token, client_id: app.clientId }))
      .toMatchObject({ status: 200 })
    const { listConnections } = await import('@/lib/connections/list-connections')
    expect((await listConnections(me.id)).map(row => row.id)).toContain(app.id)
  })
})

it('ADEV-1618: the nightly prune removes codes a day after they expire', async () => {
  const { cleanupExpiredTokens } = await import('@/lib/oauth/login-record-retention')
  await prisma.oAuthDeviceCode.deleteMany({ where: { clientId: app.id } })
  await start()
  wait(23 * 60 * 60)
  const prune = () => cleanupExpiredTokens({ now: new Date(), env: { OAUTH_TOKEN_PRUNE: 'delete' } })
  await prune()
  expect(await prisma.oAuthDeviceCode.count({ where: { clientId: app.id } })).toBe(1)
  wait(2 * 60 * 60)
  await prune()
  expect(await prisma.oAuthDeviceCode.count({ where: { clientId: app.id } })).toBe(0)
})
