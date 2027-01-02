import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1284: Messages answered by the sender's own computer, against real rows.
 * The claim and the reply are conditional updates, so only a real database shows
 * that two computers cannot both win.
 */
const broadcastToUsers = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/sse-utils', () => ({ broadcastToUsers }))
const enqueueJob = vi.hoisted(() => vi.fn(async () => 'queued'))
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob }))
const flag = vi.hoisted(() => ({ on: true }))
vi.mock('@/lib/feature-flags', () => ({ isFeatureEnabled: async () => flag.on }))

let prisma: PrismaClient
let computer: typeof import('@/lib/chat-computer')
let agents: Record<'astrid' | 'claude' | 'codex' | 'copilot', string>
const prefix = runPrefix('chatcomputer')

beforeAll(async () => {
  prisma = await connectAppPrisma()
  computer = await import('@/lib/chat-computer')
  const { agentEmail } = await import('@/lib/brand/agent-emails')
  const ensure = async (mailbox: string, name: string) =>
    (
      await prisma.user.upsert({
        where: { email: agentEmail(mailbox) },
        update: { isAIAgent: true },
        create: { email: agentEmail(mailbox), name, isAIAgent: true },
      })
    ).id
  agents = {
    astrid: await ensure('astrid', 'Astrid'),
    claude: await ensure('claude', 'Claude Agent'),
    codex: await ensure('codex', 'Codex Agent'),
    copilot: await ensure('copilot', 'GitHub Copilot Agent'),
  }
})

const channels: string[] = []
beforeEach(() => {
  flag.on = true
  broadcastToUsers.mockClear()
  enqueueJob.mockClear()
})

afterAll(async () => {
  if (!prisma) return
  await prisma.chatChannel.deleteMany({ where: { id: { in: channels } } })
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

async function person(mode: 'polling' | 'api' | null = 'polling') {
  return prisma.user.create({
    data: {
      ...buildUserCreate({ email: `${prefix}-${Math.random().toString(36).slice(2)}@example.test` }),
      mcpSettings: mode ? JSON.stringify({ agentModes: { astrid: mode } }) : null,
    },
  })
}

async function personalChannel(userId: string) {
  const channel = await prisma.chatChannel.create({ data: { virtualKey: `virtual-chat:${userId}:my-tasks` } })
  channels.push(channel.id)
  return channel.id
}

async function sharedList(ownerId: string, memberId: string) {
  const list = await prisma.taskList.create({ data: buildListCreate(ownerId) })
  await prisma.listMember.create({ data: { listId: list.id, userId: memberId, role: 'member' } })
  const channel = await prisma.chatChannel.create({ data: { listId: list.id } })
  channels.push(channel.id)
  return { listId: list.id, channelId: channel.id }
}

const say = (channelId: string, authorId: string, content: string) =>
  prisma.chatMessage.create({ data: { channelId, authorId, content } })
const record = (messageId: string, userId: string, sentInApp = true) =>
  computer.recordForOwnComputer({ messageId, userId, sentInApp })

async function waitingMessage() {
  const user = await person()
  const channelId = await personalChannel(user.id)
  const message = await say(channelId, user.id, 'What is due today?')
  await record(message.id, user.id)
  return { userId: user.id, channelId, messageId: message.id }
}

describe("who can reach a person's computer (ADEV-1284)", () => {
  it('records nothing for someone who never changed the choice', async () => {
    const user = await person(null)
    const message = await say(await personalChannel(user.id), user.id, 'hello')
    expect(await record(message.id, user.id)).toEqual({ chosen: false })
    expect(await prisma.chatComputerRequest.count({ where: { userId: user.id } })).toBe(0)
  })

  it('records nothing while the feature is off for them, whatever is stored', async () => {
    const user = await person()
    const message = await say(await personalChannel(user.id), user.id, 'hello')
    flag.on = false
    expect(await record(message.id, user.id)).toEqual({ chosen: false })
  })

  it("never starts a run for another member's message", async () => {
    const owner = await person()
    const member = await person(null)
    const { channelId } = await sharedList(owner.id, member.id)
    const message = await say(channelId, member.id, `@[Claude](${agents.claude}) run this`)

    // The member's own post, then the owner's app handing the member's message off.
    expect(await record(message.id, member.id)).toEqual({ chosen: false })
    expect(await record(message.id, owner.id)).toMatchObject({ chosen: true, recorded: false })

    expect(await prisma.chatComputerRequest.count({ where: { messageId: message.id } })).toBe(0)
    expect((await computer.checkIn({ userId: owner.id, computerId: 'mac' })).pending).toEqual([])
  })

  it("does not let a tool holding the person's token start a run", async () => {
    const user = await person()
    const message = await say(await personalChannel(user.id), user.id, 'hello')
    expect(await record(message.id, user.id, false)).toMatchObject({ chosen: true, recorded: false })
  })

  it("refuses another person's computer", async () => {
    const { messageId } = await waitingMessage()
    const stranger = await person()
    const action = { userId: stranger.id, computerId: 'pc', messageId }
    expect(await computer.claimRequest(action)).toMatchObject({ ok: false, status: 404 })
    expect(await computer.replyToRequest({ ...action, claimToken: 'guess', content: 'hi' })).toMatchObject({ status: 404 })
    expect((await computer.checkIn({ userId: stranger.id, computerId: 'pc' })).pending).toEqual([])
  })

  it('stops at a list the person has left', async () => {
    const owner = await person(null)
    const member = await person()
    const { listId, channelId } = await sharedList(owner.id, member.id)
    const message = await say(channelId, member.id, `@[Astrid](${agents.astrid}) help`)
    await record(message.id, member.id)
    await prisma.listMember.deleteMany({ where: { listId, userId: member.id } })

    expect(await computer.claimRequest({ userId: member.id, computerId: 'mac', messageId: message.id })).toMatchObject({ status: 404 })
    expect((await computer.checkIn({ userId: member.id, computerId: 'mac' })).pending).toEqual([])
  })
})

describe('which messages it answers (ADEV-1284)', () => {
  it('signs as the agent that was mentioned in a list, and ignores a message to nobody', async () => {
    const owner = await person()
    const member = await person(null)
    const { channelId, listId } = await sharedList(owner.id, member.id)
    const toClaude = await say(channelId, owner.id, `@[Claude](${agents.claude}) hi`)
    const toNobody = await say(channelId, owner.id, 'lunch?')

    expect(await record(toClaude.id, owner.id)).toMatchObject({ recorded: true })
    expect(await record(toNobody.id, owner.id)).toMatchObject({ recorded: false })

    const { pending } = await computer.checkIn({ userId: owner.id, computerId: 'mac' })
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ messageId: toClaude.id, listId, agent: { id: agents.claude } })
  })

  it('leaves a personal message that names a different agent to that agent', async () => {
    const user = await person()
    const message = await say(await personalChannel(user.id), user.id, `@[Codex](${agents.codex}) hi`)
    expect(await record(message.id, user.id)).toMatchObject({ chosen: true, recorded: false })
  })

  it('hands off to the computer and calls no provider, once however often it is asked', async () => {
    const { userId, channelId, messageId } = await waitingMessage()
    const { handOffAstridReply } = await import('@/lib/astrid-handoff')
    const args = { channelId, userId, messageId, content: 'What is due today?', sentInApp: true }
    expect(await handOffAstridReply(args)).toEqual({ ok: true, dispatched: 'own-computer' })
    expect(await handOffAstridReply(args)).toEqual({ ok: true, dispatched: 'own-computer' })
    expect(enqueueJob).not.toHaveBeenCalled()
    expect(await prisma.chatComputerRequest.count({ where: { userId } })).toBe(1)
  })

  it('goes to the computer whichever model powers Astrid in Settings (with ADEV-1290)', async () => {
    const { userId, channelId, messageId } = await waitingMessage()
    const aiAssistantSettings = JSON.stringify({ defaultAgentId: agents.claude })
    await prisma.user.update({ where: { id: userId }, data: { aiAssistantSettings } })
    const { handOffAstridReply } = await import('@/lib/astrid-handoff')
    const args = { channelId, userId, messageId, content: 'What is due today?', sentInApp: true }
    expect(await handOffAstridReply(args)).toEqual({ ok: true, dispatched: 'own-computer' })
    expect(enqueueJob).not.toHaveBeenCalled()
  })
})

describe('a list message the client says is hers (ADEV-1561)', () => {
  async function handOff(content: string, over: { sentInApp?: boolean; byMember?: boolean } = {}) {
    const owner = await person()
    const member = await person(null)
    const { channelId } = await sharedList(owner.id, member.id)
    const message = await say(channelId, over.byMember ? member.id : owner.id, content)
    // Posting asks first, and a list message that mentions nobody is not recorded then.
    expect(await record(message.id, owner.id)).toMatchObject({ recorded: false })
    const { handOffAstridReply } = await import('@/lib/astrid-handoff')
    const result = await handOffAstridReply({
      channelId, userId: owner.id, messageId: message.id, content, sentInApp: over.sentInApp ?? true,
    })
    return { result, rows: await prisma.chatComputerRequest.findMany({ where: { messageId: message.id } }) }
  }

  it("goes to the sender's computer, as Astrid", async () => {
    const { result, rows } = await handOff('Yes')
    expect(result).toEqual({ ok: true, dispatched: 'own-computer' })
    expect(rows).toMatchObject([{ agentId: agents.astrid }])
    expect(enqueueJob).not.toHaveBeenCalled()
  })

  it.each([
    ["another member's message", { byMember: true }],
    ['a message a tool sent', { sentInApp: false }],
  ])('starts no run for %s', async (_name, over) => {
    const { result, rows } = await handOff('Yes', over)
    expect(result).toMatchObject({ dispatched: 'none' })
    expect(rows).toEqual([])
  })

  it('leaves a message that names a different agent to that agent', async () => {
    const { result, rows } = await handOff(`@[Codex](${agents.codex}) hi`)
    expect(result).toMatchObject({ dispatched: 'none' })
    expect(rows).toEqual([])
  })
})

describe('the message before, as the server reads it (ADEV-1561)', () => {
  it('is the one just before in the same conversation, or the one replied to', async () => {
    const owner = await person(null)
    const member = await person(null)
    const { channelId } = await sharedList(owner.id, member.id)
    const elsewhere = await sharedList(owner.id, member.id)
    const at = (seconds: number) => new Date(seconds * 1000)
    const post = (seconds: number, authorId: string, content: string, over = {}) =>
      prisma.chatMessage.create({ data: { channelId, authorId, content, createdAt: at(seconds), ...over } })
    const { answersHerQuestion } = await import('@/lib/astrid-agent/whose-message')

    const question = await post(1, agents.claude, 'Add it?', { clientRequestId: `astrid-reply:${prefix}` })
    const yes = await post(2, owner.id, 'Yes')
    await post(3, agents.claude, 'Elsewhere?', { channelId: elsewhere.channelId, clientRequestId: `astrid-reply:${prefix}-2` })
    const later = await post(4, owner.id, 'thanks')
    const reply = await post(5, owner.id, 'Yes', { replyToId: question.id })

    expect(await answersHerQuestion(yes)).toBe(true)
    expect(await answersHerQuestion(later)).toBe(false)
    expect(await answersHerQuestion(reply)).toBe(true)
  })
})

describe('claiming and answering (ADEV-1284)', () => {
  it('gives a message to exactly one of two computers', async () => {
    const { userId, messageId } = await waitingMessage()
    const claims = await Promise.all(
      ['mac', 'pc', 'mini', 'laptop'].map(computerId => computer.claimRequest({ userId, computerId, messageId })),
    )
    expect(claims.filter(claim => claim.ok)).toHaveLength(1)
    expect(claims.filter(claim => !claim.ok).every(claim => !claim.ok && claim.status === 409)).toBe(true)
  })

  it('posts one reply, and answers a retry with the first', async () => {
    const { userId, channelId, messageId } = await waitingMessage()
    const claim = await computer.claimRequest({ userId, computerId: 'mac', messageId })
    if (!claim.ok) throw new Error('not claimed')
    const reply = { userId, computerId: 'mac', messageId, claimToken: claim.claimToken }

    const [first, second] = await Promise.all([
      computer.replyToRequest({ ...reply, content: 'Two things.' }),
      computer.replyToRequest({ ...reply, content: 'Two things.' }),
    ])
    const retry = await computer.replyToRequest({ ...reply, content: 'Something else' })

    expect([first, second].map(r => r.ok && r.duplicate).sort()).toEqual([false, true])
    expect(retry).toMatchObject({ ok: true, duplicate: true, message: { content: 'Two things.', authorId: agents.astrid } })
    expect(await prisma.chatMessage.count({ where: { channelId, authorId: agents.astrid } })).toBe(1)
    expect((await computer.getComputerStatus(userId, channelId)).requests).toEqual([])
  })

  it('names the agent that answers, in the working line, the typing events and the reply (ADEV-1391)', async () => {
    const { userId, channelId, messageId } = await waitingMessage()
    broadcastToUsers.mockClear()
    const claim = await computer.claimRequest({ userId, computerId: 'mac', messageId, harness: 'copilot' })
    if (!claim.ok) throw new Error('not claimed')

    const [working] = (await computer.getComputerStatus(userId, channelId)).requests
    expect(working.state).toBe('working')
    expect(working.agentName).toMatch(/Copilot/)
    expect(broadcastToUsers).toHaveBeenCalledWith(
      [userId],
      expect.objectContaining({
        type: 'agent_typing_start',
        data: expect.objectContaining({ agentId: agents.copilot, agentName: working.agentName }),
      }),
    )
    expect(
      await computer.replyToRequest({ userId, computerId: 'mac', messageId, claimToken: claim.claimToken, content: 'Hi' }),
    ).toMatchObject({ ok: true, message: { authorId: agents.copilot } })
  })

  it('does not rename a message for a computer that lost the claim (ADEV-1391)', async () => {
    const { userId, messageId } = await waitingMessage()
    await computer.claimRequest({ userId, computerId: 'mac', messageId, harness: 'claude' })
    expect(await computer.claimRequest({ userId, computerId: 'pc', messageId, harness: 'copilot' })).toMatchObject({ status: 409 })
    expect((await prisma.chatComputerRequest.findUniqueOrThrow({ where: { messageId } })).agentId).toBe(agents.claude)
  })

  it('lets another computer take over after a crash, and refuses the late first one', async () => {
    const { userId, messageId } = await waitingMessage()
    const crashed = await computer.claimRequest({ userId, computerId: 'mac', messageId })
    if (!crashed.ok) throw new Error('not claimed')
    await prisma.chatComputerRequest.update({ where: { messageId }, data: { leaseExpiresAt: new Date(Date.now() - 1000) } })

    const second = await computer.claimRequest({ userId, computerId: 'pc', messageId })
    expect(second.ok).toBe(true)
    const late = { userId, computerId: 'mac', messageId, claimToken: crashed.claimToken }
    expect(await computer.renewClaim(late)).toMatchObject({ ok: false, status: 409 })
    expect(await computer.replyToRequest({ ...late, content: 'late' })).toMatchObject({ ok: false, status: 409 })
  })

  it('puts a released message back for any computer, and refuses the old claim', async () => {
    const { userId, channelId, messageId } = await waitingMessage()
    const claim = await computer.claimRequest({ userId, computerId: 'mac', messageId })
    if (!claim.ok) throw new Error('not claimed')
    const held = { userId, computerId: 'mac', messageId, claimToken: claim.claimToken }
    expect(await computer.releaseClaim({ ...held, claimToken: 'guess' })).toMatchObject({ ok: false, status: 409 })
    expect(await computer.releaseClaim(held)).toEqual({ ok: true })

    expect((await computer.getComputerStatus(userId, channelId)).requests[0].state).toBe('waiting')
    expect(await computer.replyToRequest({ ...held, content: 'late' })).toMatchObject({ ok: false, status: 409 })
    expect(await computer.claimRequest({ userId, computerId: 'pc', messageId })).toMatchObject({ ok: true })
  })

  it("withdraws a message a tool rewrote, so its words never reach the computer", async () => {
    const { userId, messageId } = await waitingMessage()
    await computer.withdrawFromComputer(messageId)
    expect((await computer.checkIn({ userId, computerId: 'mac' })).pending).toEqual([])
    expect(await computer.claimRequest({ userId, computerId: 'mac', messageId })).toMatchObject({ status: 404 })
  })

  it('does not answer twice when the server had already replied', async () => {
    const { userId, channelId, messageId } = await waitingMessage()
    const { replyRequestId } = await import('@/lib/chat-reply-key')
    await prisma.chatMessage.create({
      data: { channelId, authorId: agents.astrid, content: 'From the server', clientRequestId: replyRequestId(messageId) },
    })
    const claim = await computer.claimRequest({ userId, computerId: 'mac', messageId })
    if (!claim.ok) throw new Error('not claimed')
    expect(
      await computer.replyToRequest({ userId, computerId: 'mac', messageId, claimToken: claim.claimToken, content: 'mine' }),
    ).toMatchObject({ ok: true, duplicate: true, message: { content: 'From the server' } })
    expect((await computer.getComputerStatus(userId, channelId)).requests).toEqual([])
  })
})

describe('what the person sees (ADEV-1284)', () => {
  const state = async (userId: string, channelId: string) =>
    (await computer.getComputerStatus(userId, channelId)).requests[0]?.state

  it('goes offline, waiting, working, offline as the computer comes and goes', async () => {
    const { userId, channelId, messageId } = await waitingMessage()
    expect(await state(userId, channelId)).toBe('offline')

    // Off when it was sent, on now: the message is still there.
    const { pending } = await computer.checkIn({ userId, computerId: 'mac', name: 'Studio' })
    expect(pending.map(message => message.messageId)).toEqual([messageId])
    expect(await state(userId, channelId)).toBe('waiting')

    await computer.claimRequest({ userId, computerId: 'mac', messageId })
    expect(await state(userId, channelId)).toBe('working')

    const past = new Date(Date.now() - 10 * 60_000)
    await prisma.chatComputerRequest.update({ where: { messageId }, data: { leaseExpiresAt: past } })
    await prisma.chatComputer.updateMany({ where: { userId }, data: { lastSeenAt: past } })
    expect(await state(userId, channelId)).toBe('offline')
  })

  it('names the agent the computer last seen answers with (ADEV-1761)', async () => {
    const { userId, messageId } = await waitingMessage()
    const harness = async () => (await computer.getComputerStatus(userId, null)).computer.harness
    expect(await harness()).toBeNull()

    // A helper published before this says it only when it claims, and its later calls leave it alone.
    await computer.checkIn({ userId, computerId: 'mac' })
    expect(await harness()).toBeNull()
    const claim = await computer.claimRequest({ userId, computerId: 'mac', messageId, harness: 'codex' })
    if (!claim.ok) throw new Error('not claimed')
    await computer.renewClaim({ userId, computerId: 'mac', messageId, claimToken: claim.claimToken })
    await computer.checkIn({ userId, computerId: 'mac' })
    expect(await harness()).toBe('codex')

    // The command was run again with another agent, before any message.
    await computer.checkIn({ userId, computerId: 'mac', harness: 'copilot' })
    expect(await harness()).toBe('copilot')

    // Another computer, seen since.
    await prisma.chatComputer.updateMany({ where: { userId }, data: { lastSeenAt: new Date(Date.now() - 60_000) } })
    await computer.checkIn({ userId, computerId: 'pc', harness: 'claude' })
    expect(await harness()).toBe('claude')
  })

  it('is working for a minute after each renewal, and no longer', async () => {
    const { userId, channelId, messageId } = await waitingMessage()
    const claim = await computer.claimRequest({ userId, computerId: 'mac', messageId })
    if (!claim.ok) throw new Error('not claimed')
    expect(claim.renewSeconds).toBe(20)
    const secondsLeft = (iso: string) => Math.round((Date.parse(iso) - Date.now()) / 1000)
    expect(secondsLeft(claim.leaseExpiresAt)).toBeGreaterThan(50)
    expect(secondsLeft(claim.leaseExpiresAt)).toBeLessThanOrEqual(60)

    await prisma.chatComputerRequest.update({ where: { messageId }, data: { leaseExpiresAt: new Date(Date.now() - 1) } })
    expect(await state(userId, channelId)).toBe('waiting')
    // The same computer coming back in time, before another took it.
    expect(await computer.renewClaim({ userId, computerId: 'mac', messageId, claimToken: claim.claimToken })).toMatchObject({ ok: true })
    expect(await state(userId, channelId)).toBe('working')
  })

  it('sends shipped apps their typing events: start on claim and renewal, stop at the end', async () => {
    const owner = await person()
    const member = await person(null)
    const { channelId } = await sharedList(owner.id, member.id)
    const message = await say(channelId, owner.id, `@[Claude](${agents.claude}) hi`)
    await record(message.id, owner.id)
    const typing = () =>
      (broadcastToUsers.mock.calls as unknown as Array<[string[], { type: string; data: Record<string, unknown> }]>)
        .filter(([, event]) => event.type.startsWith('agent_typing'))
        .map(([to, event]) => ({ to: [...to].sort(), type: event.type, data: event.data }))
    const to = [owner.id, member.id].sort()
    const start = { to, type: 'agent_typing_start', data: { agentId: agents.claude, agentName: 'Claude', channelId } }
    const stop = { to, type: 'agent_typing_stop', data: { agentId: agents.claude, channelId } }

    const claim = async () => {
      const claimed = await computer.claimRequest({ userId: owner.id, computerId: 'mac', messageId: message.id })
      if (!claimed.ok) throw new Error('not claimed')
      return { userId: owner.id, computerId: 'mac', messageId: message.id, claimToken: claimed.claimToken }
    }
    const first = await claim()
    await computer.renewClaim(first)
    expect(typing()).toEqual([start, start])
    await computer.releaseClaim(first)
    await computer.replyToRequest({ ...(await claim()), content: 'Hello' })
    expect(typing()).toEqual([start, start, stop, start, stop])
  })

  it('tells only the sender', async () => {
    const owner = await person()
    const member = await person()
    const { channelId } = await sharedList(owner.id, member.id)
    const message = await say(channelId, owner.id, `@[Claude](${agents.claude}) hi`)
    await record(message.id, owner.id)

    expect((await computer.getComputerStatus(member.id, channelId)).requests).toEqual([])
    expect(broadcastToUsers).toHaveBeenCalledTimes(1)
    expect(broadcastToUsers).toHaveBeenCalledWith([owner.id], expect.objectContaining({ type: 'chat_computer_updated' }))
  })

  it('drops unclaimed messages when the person switches back, and keeps their other settings', async () => {
    const { userId, messageId } = await waitingMessage()
    await prisma.user.update({
      where: { id: userId },
      data: { mcpSettings: JSON.stringify({ apiKeys: { claude: { encrypted: 'x' } }, agentModes: { astrid: 'polling', codex: 'off' } }) },
    })
    const { chooseMessagesMode } = await import('@/lib/messages-choice')
    expect(await chooseMessagesMode(userId, 'api')).toBe(true)
    expect(await prisma.chatComputerRequest.count({ where: { messageId } })).toBe(0)
    const saved = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { mcpSettings: true } })
    expect(JSON.parse(saved.mcpSettings!)).toEqual({
      apiKeys: { claude: { encrypted: 'x' } },
      agentModes: { astrid: 'api', codex: 'off' },
    })
  })
})
