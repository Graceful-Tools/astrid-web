/**
 * ADEV-390: the UI suites' narrow login. The unattended Mac holds UITEST_MINT_SECRET instead of
 * the production database URL and NEXTAUTH_SECRET, so this route is the whole of what that secret
 * can do: mint or delete a `uitest+<runId>` run, and nothing for a caller without it.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { decode } from 'next-auth/jwt'

const mintMock = vi.fn()
const deleteMock = vi.fn()
const reapMock = vi.fn()
vi.mock('@/lib/uitest-run-service', () => ({
  mintRunInAppDatabase: async (runId: string) => ({ reaped: await reapMock(), fixtures: await mintMock(runId) }),
  deleteRunInAppDatabase: (runId: string) => deleteMock(runId),
}))

import { POST, DELETE } from '@/app/api/internal/uitest-runs/route'

const URL_BASE = 'https://www.example.test/api/internal/uitest-runs'

function post(body: unknown, auth: string | null = 'Bearer mint-secret') {
  return new NextRequest(URL_BASE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) },
    body: JSON.stringify(body),
  })
}

function del(runId: string, auth: string | null = 'Bearer mint-secret') {
  return new NextRequest(`${URL_BASE}?runId=${encodeURIComponent(runId)}`, {
    method: 'DELETE',
    headers: auth ? { Authorization: auth } : {},
  })
}

describe('/api/internal/uitest-runs (ADEV-390)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.UITEST_MINT_SECRET = 'mint-secret'
    process.env.NEXTAUTH_SECRET = 'nextauth-secret-at-least-32-characters'
    reapMock.mockResolvedValue([])
    mintMock.mockResolvedValue({ runId: 'r1', user: { id: 'u1', email: 'uitest+r1@example.test' } })
    deleteMock.mockResolvedValue(2)
  })

  it('fails closed with no secret configured', async () => {
    delete process.env.UITEST_MINT_SECRET
    expect((await POST(post({ runId: 'r1' }, 'Bearer '))).status).toBe(401)
    expect((await POST(post({ runId: 'r1' }, 'Bearer undefined'))).status).toBe(401)
    expect(mintMock).not.toHaveBeenCalled()
  })

  it('refuses a wrong or missing secret', async () => {
    expect((await POST(post({ runId: 'r1' }, 'Bearer nope'))).status).toBe(401)
    expect((await POST(post({ runId: 'r1' }, null))).status).toBe(401)
    expect((await DELETE(del('r1', 'Bearer nope'))).status).toBe(401)
    expect(mintMock).not.toHaveBeenCalled()
    expect(deleteMock).not.toHaveBeenCalled()
  })

  it('refuses a run id that could name another account', async () => {
    for (const runId of ['', 'r1-owner', 'Bad', '../x', 'a'.repeat(49)]) {
      expect((await POST(post({ runId }))).status).toBe(400)
      expect((await DELETE(del(runId))).status).toBe(400)
    }
    expect(mintMock).not.toHaveBeenCalled()
    expect(deleteMock).not.toHaveBeenCalled()
  })

  it('mints a run and returns a session cookie for its user', async () => {
    const res = await POST(post({ runId: 'r1' }))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(reapMock).toHaveBeenCalled()
    expect(mintMock).toHaveBeenCalledWith('r1')
    expect(json.fixtures.user.id).toBe('u1')
    const token = String(json.cookie).replace('__Secure-next-auth.session-token=', '')
    const claims = await decode({ token, secret: process.env.NEXTAUTH_SECRET! })
    expect(claims?.sub).toBe('u1')
    expect(claims?.email).toBe('uitest+r1@example.test')
  })

  it('ADEV-994: a failed mint answers 500 naming the stage and database code, not the message', async () => {
    mintMock.mockRejectedValue(Object.assign(new Error('password authentication failed for user "x"'), { code: '28P01' }))
    const res = await POST(post({ runId: 'r1' }))
    expect(res.status).toBe(500)
    const json = await res.json()
    expect(json).toEqual({ error: 'Mint failed', stage: 'database', errorCode: '28P01' })
  })

  it('deletes a run', async () => {
    const res = await DELETE(del('r1'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ removed: 2 })
    expect(deleteMock).toHaveBeenCalledWith('r1')
  })
})
