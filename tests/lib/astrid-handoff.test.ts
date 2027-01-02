/**
 * Task f0700542 — the server half of the on-device Astrid handoff.
 *
 * The cases that matter are the ones where getting it wrong is worse than the
 * bug being fixed: dispatching twice, dispatching for a channel the caller
 * cannot read, or dispatching for a message that lives somewhere else.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

const canAccessChatChannel = vi.hoisted(() => vi.fn())
vi.mock('@/lib/chat-access', () => ({ canAccessChatChannel }))

const resolveDefaultAgentWithReason = vi.hoisted(() => vi.fn())
vi.mock('@/lib/resolve-default-agent', () => ({ resolveDefaultAgentWithReason }))

const postAstridModelSetupPrompt = vi.hoisted(() => vi.fn())
vi.mock('@/lib/astrid-agent/model-setup-prompt', () => ({ postAstridModelSetupPrompt }))

const processAstridMessage = vi.hoisted(() => vi.fn())
vi.mock('@/lib/astrid-agent-runtime', () => ({ processAstridMessage }))

// The reply is a durable job now (AWTD-1460). Run it inline through the real
// handler, so these assertions still pin what reaches the Astrid runtime.
const enqueueJob = vi.hoisted(() => vi.fn())
vi.mock('@/lib/jobs/queue', async () => {
  const { JOB_HANDLERS } = await import('@/lib/jobs/handlers')
  enqueueJob.mockImplementation(async (kind: keyof typeof JOB_HANDLERS, payload: never) => {
    await JOB_HANDLERS[kind](payload)
    return 'queued'
  })
  return { enqueueJob }
})

const broadcastToUsers = vi.hoisted(() => vi.fn())
vi.mock('@/lib/sse-utils', () => ({ broadcastToUsers }))

// vi.mock factories are hoisted above the imports, so a plain `import { BRAND }`
// is still in its temporal dead zone when this runs — `Cannot access
// '__vi_import_1__' before initialization`. vi.hoisted with a dynamic import is
// evaluated in the hoisted block itself, which is why it works here (AWTD-867).
const { BRAND } = await vi.hoisted(async () => await import('@/lib/brand/config'))
vi.mock('@/lib/astrid-agent', () => ({ ASTRID_EMAIL: `astrid@${BRAND.agentEmailDomain}` }))

const cacheGet = vi.hoisted(() => vi.fn())
const cacheSet = vi.hoisted(() => vi.fn())
vi.mock('@/lib/redis', () => ({ RedisCache: { get: cacheGet, set: cacheSet } }))

const messageFindUnique = vi.hoisted(() => vi.fn())
const channelFindUnique = vi.hoisted(() => vi.fn())
const userFindUnique = vi.hoisted(() => vi.fn())
const userFindMany = vi.hoisted(() => vi.fn())
vi.mock('@/lib/prisma', () => ({
  prisma: {
    chatMessage: { findUnique: messageFindUnique },
    chatChannel: { findUnique: channelFindUnique },
    user: { findUnique: userFindUnique, findMany: userFindMany },
  },
}))

import { handOffAstridReply, replyRequestId } from '@/lib/astrid-handoff'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

const base = {
  channelId: 'channel-1',
  userId: 'user-1',
  userName: 'Jon',
  messageId: 'msg-1',
  content: 'what should I do today?',
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma8.reset()
  // The message before this one, and who is on the list: she asked nothing, and nobody is.
  prisma8.answer('ChatMessage.first', null)
  prisma8.answer('TaskList.first', null)
  canAccessChatChannel.mockResolvedValue(true)
  messageFindUnique.mockResolvedValue({ channelId: 'channel-1' })
  channelFindUnique.mockResolvedValue({ listId: 'list-1' })
  cacheGet.mockResolvedValue(null)
  cacheSet.mockResolvedValue(undefined)
  resolveDefaultAgentWithReason.mockResolvedValue({ agentId: 'agent-astrid' })
  postAstridModelSetupPrompt.mockResolvedValue(undefined)
  userFindUnique.mockResolvedValue({ email: `astrid@${BRAND.agentEmailDomain}` })
  processAstridMessage.mockResolvedValue(undefined)
})

describe('handOffAstridReply (task f0700542)', () => {
  it('dispatches Astrid when she is the selected agent', async () => {
    const result = await handOffAstridReply(base)

    expect(result).toEqual({ ok: true, dispatched: 'astrid' })
    expect(processAstridMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        userMessage: 'what should I do today?',
        channelId: 'channel-1',
        listId: 'list-1',
        replyClientRequestId: replyRequestId('msg-1'),
      })
    )
  })

  it('passes a DERIVED reply idempotency key, not one the caller chose', async () => {
    await handOffAstridReply(base)

    // ChatMessage.clientRequestId is unique, so this is what stops a racing
    // second generation from posting a duplicate reply. Deriving it means a
    // caller cannot collide with someone else's key.
    const passed = processAstridMessage.mock.calls[0][0].replyClientRequestId
    expect(passed).toBe('astrid-reply:msg-1')
    // …and the job itself is keyed on the message: a second enqueue is a no-op.
    expect(enqueueJob).toHaveBeenCalledWith('astrid-handoff', expect.anything(), { dedupeKey: 'astrid-handoff:msg-1' })
  })

  it('refuses a repeat handoff for the same message without spending a model call', async () => {
    cacheGet.mockResolvedValue('user-1')

    const result = await handOffAstridReply(base)

    expect(result).toEqual({ ok: true, dispatched: 'none', reason: 'duplicate' })
    expect(processAstridMessage).not.toHaveBeenCalled()
    expect(broadcastToUsers).not.toHaveBeenCalled()
  })

  it('claims the message before dispatching, so a retry hits the claim', async () => {
    await handOffAstridReply(base)

    expect(cacheSet).toHaveBeenCalledWith('astrid-handoff:msg-1', 'user-1', expect.any(Number))
  })

  it('404s a channel the caller cannot access, without confirming it exists', async () => {
    canAccessChatChannel.mockResolvedValue(false)

    const result = await handOffAstridReply(base)

    expect(result).toEqual({ ok: false, status: 404, error: 'Channel not found' })
    expect(processAstridMessage).not.toHaveBeenCalled()
  })

  it('404s a message that belongs to a DIFFERENT channel', async () => {
    // Otherwise a caller could hand off an id from a channel they cannot read
    // and have the reply posted into one they can.
    messageFindUnique.mockResolvedValue({ channelId: 'someone-elses-channel' })

    const result = await handOffAstridReply(base)

    expect(result.ok).toBe(false)
    expect(processAstridMessage).not.toHaveBeenCalled()
  })

  it('404s a message that does not exist', async () => {
    messageFindUnique.mockResolvedValue(null)

    expect((await handOffAstridReply(base)).ok).toBe(false)
  })

  it('400s a missing message_id and a blank content', async () => {
    expect(await handOffAstridReply({ ...base, messageId: undefined })).toMatchObject({
      ok: false,
      status: 400,
    })
    expect(await handOffAstridReply({ ...base, content: '   ' })).toMatchObject({
      ok: false,
      status: 400,
    })
    expect(processAstridMessage).not.toHaveBeenCalled()
  })

  it('sends chat_mention when the selected agent is an external one', async () => {
    userFindUnique.mockResolvedValue({ email: 'other@agents.example' })

    const result = await handOffAstridReply(base)

    expect(result).toEqual({ ok: true, dispatched: 'external-agent' })
    expect(broadcastToUsers).toHaveBeenCalledWith(
      ['agent-astrid'],
      expect.objectContaining({ type: 'chat_mention' })
    )
    expect(processAstridMessage).not.toHaveBeenCalled()
  })

  it('reports no-agent rather than erroring when nothing is configured', async () => {
    resolveDefaultAgentWithReason.mockResolvedValue({ agentId: null, reason: 'none' })

    // The client was right to hand off; there is simply nobody to answer.
    expect(await handOffAstridReply(base)).toEqual({
      ok: true,
      dispatched: 'none',
      reason: 'no-agent',
    })
    expect(postAstridModelSetupPrompt).not.toHaveBeenCalled()
  })

  it.each([
    ['nobody is selected', { agentId: null, reason: 'none' }],
    ['another agent is the default', { agentId: 'agent-claude' }],
  ])('ADEV-1283: an explicit @Astrid is answered by Astrid when %s', async (_name, resolution) => {
    messageFindUnique.mockResolvedValue({
      channelId: 'channel-1',
      content: '@[Claude](agent-claude) or @[Astrid](agent-astrid), what is due?',
    })
    userFindMany.mockResolvedValue([{ id: 'agent-astrid' }])
    resolveDefaultAgentWithReason.mockResolvedValue(resolution)

    expect(await handOffAstridReply(base)).toEqual({ ok: true, dispatched: 'astrid' })
    expect(processAstridMessage).toHaveBeenCalledTimes(1)
    expect(broadcastToUsers).not.toHaveBeenCalled()
  })

  it.each(['no-key', 'on-device', 'invalid-agent'] as const)(
    'AWTD-1054: posts the setup prompt when the selected assistant cannot run (%s)',
    async (reason) => {
      // Before AWTD-1054 these all came back as no-agent and nobody answered:
      // an iOS user whose device cannot run the on-device model, or whose
      // chosen assistant has no key, handed off into silence.
      resolveDefaultAgentWithReason.mockResolvedValue({ agentId: null, reason })

      const result = await handOffAstridReply({ ...base, locale: 'fr' })

      expect(result).toEqual({ ok: true, dispatched: 'astrid' })
      expect(postAstridModelSetupPrompt).toHaveBeenCalledWith({
        channelId: 'channel-1',
        reason,
        locale: 'fr',
        clientRequestId: replyRequestId('msg-1'),
      })
      expect(processAstridMessage).not.toHaveBeenCalled()
    }
  )
})
