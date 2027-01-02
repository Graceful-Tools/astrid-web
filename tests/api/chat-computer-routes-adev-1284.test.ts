/**
 * ADEV-1284: the HTTP edge of "I run it" for Messages. What a claim or reply does
 * is in tests/integration/postgres/chat-computer-adev-1284.test.ts; here is who
 * may call, what is refused, and what each caller is told.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const caller = vi.hoisted(() => ({ source: 'session', scopes: ['*'] as string[] }))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: async () => ({
    userId: 'user-1', source: caller.source, scopes: caller.scopes, isAIAgent: false,
    user: { id: 'user-1', email: 'u@example.test', name: 'U', isAIAgent: false },
  }),
}))

const lib = vi.hoisted(() => ({
  checkIn: vi.fn(), getComputerStatus: vi.fn(), claimRequest: vi.fn(), renewClaim: vi.fn(), replyToRequest: vi.fn(),
  releaseClaim: vi.fn(), withdrawFromComputer: vi.fn(),
}))
vi.mock('@/lib/chat-access', () => ({ canAccessChatChannel: async () => true, getChatChannelRecipients: async () => [] }))
vi.mock('@/lib/chat-computer', () => lib)

const choice = vi.hoisted(() => ({ offeredMessagesMode: vi.fn(), chooseMessagesMode: vi.fn(), ownComputerAnswers: vi.fn() }))
vi.mock('@/lib/messages-choice', () => choice)
const setAgentExecutionMode = vi.hoisted(() => vi.fn())
vi.mock('@/lib/ai/agent-execution-mode', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/ai/agent-execution-mode')>()),
  getAgentExecutionModes: async () => ({ claude: 'polling' }),
  setAgentExecutionMode,
}))
vi.mock('@/services/agent-presence.service', () => ({ loadAgentLastWorkedAt: async () => ({}) }))

import { GET as getStatus, POST as postCheckIn } from '@/app/api/v1/chat/computer/route'
import { POST as postAction } from '@/app/api/v1/chat/computer/requests/[messageId]/route'
import { PUT as putMessage } from '@/app/api/v1/chat/messages/[id]/route'
import { GET as getModes, PUT as putModes } from '@/app/api/v1/users/me/agent-modes/route'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

const request = (path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
  new NextRequest(`http://localhost${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const act = (body: unknown) =>
  postAction(request('/api/v1/chat/computer/requests/m1', body), { params: Promise.resolve({ messageId: 'm1' }) })

beforeEach(() => {
  vi.clearAllMocks()
  caller.source = 'session'
  caller.scopes = ['*']
})

describe('/api/v1/chat/computer (ADEV-1284)', () => {
  it("answers with the caller's own status for one conversation", async () => {
    lib.getComputerStatus.mockResolvedValue({ enabled: true, computer: { online: true }, requests: [] })
    const response = await getStatus(request('/api/v1/chat/computer?channelId=c1'))
    expect(await response.json()).toMatchObject({ enabled: true, requests: [] })
    expect(lib.getComputerStatus).toHaveBeenCalledWith('user-1', 'c1')
  })

  it('checks a computer in, and refuses one with no usable id', async () => {
    lib.checkIn.mockResolvedValue({ enabled: true, pending: [], checkInSeconds: 45 })
    expect((await postCheckIn(request('/api/v1/chat/computer', { computerId: 'mac-1', name: ' Studio ' }))).status).toBe(200)
    expect(lib.checkIn).toHaveBeenCalledWith({ userId: 'user-1', computerId: 'mac-1', name: 'Studio' })
    for (const computerId of [undefined, '', 'has space', 'x'.repeat(129)]) {
      expect((await postCheckIn(request('/api/v1/chat/computer', { computerId }))).status).toBe(400)
    }
  })

  it('passes on the agent a computer checks in with, and ignores one it does not know (ADEV-1761)', async () => {
    lib.checkIn.mockResolvedValue({ enabled: true, pending: [], checkInSeconds: 45 })
    await postCheckIn(request('/api/v1/chat/computer', { computerId: 'mac-1', harness: 'codex' }))
    expect(lib.checkIn).toHaveBeenLastCalledWith({ userId: 'user-1', computerId: 'mac-1', harness: 'codex' })
    expect((await postCheckIn(request('/api/v1/chat/computer', { computerId: 'mac-1', harness: 'someone' }))).status).toBe(200)
    expect(lib.checkIn.mock.lastCall![0].harness).toBeUndefined()
  })

  it('needs chat:write to check in', async () => {
    caller.source = 'oauth'
    caller.scopes = ['chat:read']
    expect((await postCheckIn(request('/api/v1/chat/computer', { computerId: 'mac' }))).status).toBe(403)
    expect(lib.checkIn).not.toHaveBeenCalled()
  })
})

describe('/api/v1/chat/computer/requests/:messageId (ADEV-1284)', () => {
  it('passes a release through as the caller', async () => {
    lib.releaseClaim.mockResolvedValue({ ok: true })
    expect((await act({ action: 'release', computerId: 'mac', claimToken: 't' })).status).toBe(200)
    expect(lib.releaseClaim).toHaveBeenCalledWith({ userId: 'user-1', computerId: 'mac', messageId: 'm1', claimToken: 't' })
    expect((await act({ action: 'release', computerId: 'mac' })).status).toBe(400)
  })

  it('passes a claim, a heartbeat and a reply through as the caller', async () => {
    lib.claimRequest.mockResolvedValue({ ok: true, claimToken: 't', leaseExpiresAt: 'z' })
    lib.renewClaim.mockResolvedValue({ ok: true, leaseExpiresAt: 'z' })
    lib.replyToRequest.mockResolvedValue({ ok: true, duplicate: false, message: { id: 'r' } })
    const who = { userId: 'user-1', computerId: 'mac', messageId: 'm1' }

    const claimed = await act({ action: 'claim', computerId: 'mac' })
    expect([claimed.status, await claimed.json()]).toEqual([200, expect.objectContaining({ claimToken: 't' })])
    expect(lib.claimRequest).toHaveBeenCalledWith(who)
    expect((await act({ action: 'heartbeat', computerId: 'mac', claimToken: 't' })).status).toBe(200)
    expect(lib.renewClaim).toHaveBeenCalledWith({ ...who, claimToken: 't' })
    expect((await act({ action: 'reply', computerId: 'mac', claimToken: 't', content: 'hi' })).status).toBe(201)
    expect(lib.replyToRequest).toHaveBeenCalledWith({ ...who, claimToken: 't', content: 'hi' })
  })

  it('passes on the agent a computer answers with, and ignores one it does not know (ADEV-1391)', async () => {
    lib.claimRequest.mockResolvedValue({ ok: true, claimToken: 't', leaseExpiresAt: 'z' })
    const who = { userId: 'user-1', computerId: 'mac', messageId: 'm1' }
    await act({ action: 'claim', computerId: 'mac', harness: 'copilot' })
    expect(lib.claimRequest).toHaveBeenLastCalledWith({ ...who, harness: 'copilot' })
    await act({ action: 'claim', computerId: 'mac', harness: 'codex' })
    expect(lib.claimRequest).toHaveBeenLastCalledWith({ ...who, harness: 'codex' })
    for (const harness of ['astrid', 'muse', 'someone', 7]) {
      expect((await act({ action: 'claim', computerId: 'mac', harness })).status).toBe(200)
      expect(lib.claimRequest).toHaveBeenLastCalledWith(who)
    }
  })

  it('answers a repeated reply with 200 and a lost claim with 409', async () => {
    lib.replyToRequest.mockResolvedValue({ ok: true, duplicate: true, message: { id: 'r' } })
    expect((await act({ action: 'reply', computerId: 'mac', claimToken: 't', content: 'hi' })).status).toBe(200)
    lib.claimRequest.mockResolvedValue({ ok: false, status: 409, error: 'held' })
    expect((await act({ action: 'claim', computerId: 'mac' })).status).toBe(409)
  })

  it.each([
    [{ action: 'claim' }],
    [{ action: 'steal', computerId: 'mac' }],
    [{ action: 'heartbeat', computerId: 'mac' }],
    [{ action: 'reply', computerId: 'mac', claimToken: 't', content: '  ' }],
    [null],
  ])('refuses %j', async body => {
    expect((await act(body)).status).toBe(400)
  })
})

describe('editing a message the computer has not answered (ADEV-1284)', () => {
  const update = vi.fn()
  const edit = () =>
    putMessage(request('/api/v1/chat/messages/m1', { content: 'run something else' }, 'PUT'), { params: Promise.resolve({ id: 'm1' }) })
  beforeEach(() => {
    const saved = new Date()
    update.mockReturnValue({ id: 'm1', content: 'run something else', createdAt: saved, updatedAt: saved })
    prisma8.reset()
    prisma8.answer('ChatMessage.first', { authorId: 'user-1', channelId: 'c1' })
    prisma8.answer('ChatMessage.updateFirst', update)
  })

  it("keeps the person's own edit for their computer", async () => {
    expect((await edit()).status).toBe(200)
    expect(lib.withdrawFromComputer).not.toHaveBeenCalled()
  })

  it("withdraws it first when a tool holding the person's token rewrites it", async () => {
    caller.source = 'oauth'
    expect((await edit()).status).toBe(200)
    expect(lib.withdrawFromComputer).toHaveBeenCalledWith('m1')
    expect(lib.withdrawFromComputer.mock.invocationCallOrder[0]).toBeLessThan(update.mock.invocationCallOrder[0])
  })
})

describe('the Messages choice on/api/v1/users/me/agent-modes (ADEV-1284)', () => {
  const put = (mode: string) => putModes(request('/api/v1/users/me/agent-modes', { agent: 'astrid', mode }, 'PUT'))

  it('is absent where it is not offered, and never an agent row', async () => {
    choice.offeredMessagesMode.mockResolvedValue(null)
    expect((await (await getModes(request('/api/v1/users/me/agent-modes'))).json()).modes).toEqual({ claude: 'polling' })

    choice.offeredMessagesMode.mockResolvedValue('api')
    const offered = await (await getModes(request('/api/v1/users/me/agent-modes'))).json()
    expect(offered.modes).toEqual({ claude: 'polling', astrid: 'api' })
    expect(offered.agents.map((agent: { mailbox: string }) => agent.mailbox)).not.toContain('astrid')
  })

  it('saves api and polling, and nothing else', async () => {
    choice.chooseMessagesMode.mockResolvedValue(true)
    choice.offeredMessagesMode.mockResolvedValue('polling')
    expect((await (await put('polling')).json()).modes.astrid).toBe('polling')
    expect(choice.chooseMessagesMode).toHaveBeenCalledWith('user-1', 'polling')
    expect((await put('off')).status).toBe(400)
    expect((await put('webhook')).status).toBe(400)
    expect(setAgentExecutionMode).not.toHaveBeenCalled()
  })

  it('answers 403 where the choice is not offered', async () => {
    choice.chooseMessagesMode.mockResolvedValue(false)
    expect((await put('polling')).status).toBe(403)
  })
})
