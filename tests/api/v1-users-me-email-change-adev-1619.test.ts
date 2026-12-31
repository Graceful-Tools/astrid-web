/**
 * ADEV-1619 — the sign-in email is what a new Google or Apple sign-in is matched to, so
 * changing it hands over the account. Only a signed-in session may ask for that, the old
 * address is told, and the link that applies a new address only ever goes to that address.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

type Mail = { to: string; subject: string; html: string; text: string }
const { sent, db, transport } = vi.hoisted(() => ({
  sent: [] as Mail[],
  db: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
  transport: { send: vi.fn() },
}))

vi.mock('@/lib/api-auth-middleware', () => ({
  authenticateAPI: vi.fn(),
  requireScopes: vi.fn(),
  UnauthorizedError: class extends Error {},
  ForbiddenError: class extends Error {},
  getDeprecationWarning: vi.fn(() => null),
}))
vi.mock('@/lib/prisma', () => ({ prisma: { user: db } }))
vi.mock('@/lib/system-tasks', () => ({ completeVerifyEmailTask: vi.fn() }))
vi.mock('@/lib/email-transport', () => ({
  isEmailTransportLive: () => true,
  sendTransportEmail: transport.send,
}))

import { PUT } from '@/app/api/v1/users/me/route'
import { POST } from '@/app/api/v1/users/me/verify-email/route'
import { authenticateAPI } from '@/lib/api-auth-middleware'

const OLD = 'owner@example.com'
const NEW = 'new@example.com'

const signIn = (source: 'session' | 'oauth' | 'legacy_mcp') =>
  vi.mocked(authenticateAPI).mockResolvedValue({
    userId: 'u1', source, scopes: source === 'oauth' ? ['user:write'] : ['*'], isAIAgent: false,
    user: { id: 'u1', email: OLD, name: 'Ana', isAIAgent: false },
  })

const row = (pendingEmail: string | null = null) => ({
  id: 'u1', email: OLD, name: 'Ana', pendingEmail,
  emailVerified: null, emailVerificationToken: null, emailTokenExpiresAt: null, accounts: [],
})

const put = (body: unknown) =>
  PUT(new NextRequest('http://localhost/api/v1/users/me', { method: 'PUT', body: JSON.stringify(body) }))
const verify = (action: string) =>
  POST(new NextRequest(`http://localhost/api/v1/users/me/verify-email?action=${action}`, { method: 'POST' }))

beforeEach(() => {
  vi.clearAllMocks()
  sent.length = 0
  transport.send.mockImplementation(async (mail: Mail) => {
    sent.push(mail)
    return { id: 'm1' }
  })
  db.findUnique.mockResolvedValue(row())
  db.findFirst.mockResolvedValue(null)
  db.update.mockResolvedValue({})
})

describe('PUT /api/v1/users/me email change (ADEV-1619)', () => {
  it.each(['oauth', 'legacy_mcp'] as const)('refuses an email change from a %s token and saves nothing', async (source) => {
    signIn(source)
    const res = await put({ name: 'Mallory', email: NEW })
    expect(res.status).toBe(403)
    expect(db.update).not.toHaveBeenCalled()
    expect(sent).toEqual([])
  })

  it.each(['oauth', 'legacy_mcp'] as const)('still lets a %s token change name and picture', async (source) => {
    signIn(source)
    const res = await put({ name: 'Anna', image: 'https://example.com/a.png', email: OLD })
    expect(res.status).toBe(200)
    expect(db.update).toHaveBeenCalledWith({
      where: { id: 'u1' }, data: { name: 'Anna', image: 'https://example.com/a.png' },
    })
    expect(sent).toEqual([])
  })

  it('a browser session can change it: the new address gets the link, the old one a notice without it', async () => {
    signIn('session')
    const res = await put({ email: NEW })
    expect(res.status).toBe(200)
    expect((await res.json()).emailVerificationRequired).toBe(true)

    expect(sent.map((mail) => mail.to).sort()).toEqual([NEW, OLD])
    expect(sent.find((mail) => mail.to === NEW)!.text).toContain('/auth/verify-email?token=')
    const notice = sent.find((mail) => mail.to === OLD)!
    // An address typed wrong at sign-up belongs to a stranger, so it is not told the new one.
    for (const body of [notice.html, notice.text]) {
      expect(body).not.toContain('token=')
      expect(body).not.toContain(NEW)
    }
  })

  it('a notice that cannot be delivered does not block the change', async () => {
    signIn('session')
    transport.send.mockImplementation(async (mail: Mail) => {
      if (mail.to === OLD) throw new Error('mailbox gone')
      sent.push(mail)
      return { id: 'm1' }
    })
    expect((await put({ email: NEW })).status).toBe(200)
    expect(sent.map((mail) => mail.to)).toEqual([NEW])
  })
})

describe('POST /api/v1/users/me/verify-email (ADEV-1619)', () => {
  it.each(['send', 'resend'])('refuses %s from a token while an email change is pending', async (action) => {
    signIn('oauth')
    db.findUnique.mockResolvedValue(row(NEW))
    expect((await verify(action)).status).toBe(403)
    expect(db.update).not.toHaveBeenCalled()
    expect(sent).toEqual([])
  })

  it.each(['send', 'resend'])('%s with a pending change never sends the link to the old address', async (action) => {
    signIn('session')
    db.findUnique.mockResolvedValue(row(NEW))
    expect((await verify(action)).status).toBe(200)
    const links = sent.filter((mail) => mail.text.includes('token='))
    expect(links.map((mail) => mail.to)).toEqual([NEW])
  })

  it('a token may still verify the current address and cancel a change', async () => {
    signIn('oauth')
    expect((await verify('send')).status).toBe(200)
    expect(sent.map((mail) => mail.to)).toEqual([OLD])
    db.findUnique.mockResolvedValue(row(NEW))
    expect((await verify('cancel')).status).toBe(200)
  })
})
