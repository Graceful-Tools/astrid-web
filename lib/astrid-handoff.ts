/**
 * Server-side Astrid reply, handed off by a client that declined to answer.
 *
 * Task f0700542. iOS/Mac answer Astrid ON DEVICE when the Apple Foundation
 * model is both the selected assistant and available. When it is not — the
 * user picked a server-side agent, or the model is unavailable — the client
 * stays silent, and lib/chat-mention-dispatch.ts deliberately does not
 * dispatch Astrid either, to avoid two replies to one message. The result is
 * that nobody answers. This is the missing half.
 *
 * WHY AN EXPLICIT HANDOFF rather than a flag on POST /messages: a flag needs a
 * default, and both defaults are wrong for somebody. Default-on duplicates
 * replies for every already-shipped client that answers locally; default-off
 * leaves the gap open for anyone who never sends it. An endpoint that is only
 * ever called on purpose has no default to get wrong.
 *
 * ABSENCE MEANS TODAY'S BEHAVIOUR. If a client never calls this, the server
 * does not dispatch Astrid — exactly as now. Silence is the bug being fixed,
 * but it is strictly better than duplicate replies, and it is what every
 * shipped client depends on.
 *
 * IDEMPOTENCY IS TWO-LAYER, deliberately:
 *
 *   1. A Redis claim on the source message id, so a client retry over a flaky
 *      network is refused before any model call is made. This is the cheap
 *      layer and the one that saves the token spend.
 *   2. The REPLY row carries a unique `clientRequestId` derived from the same
 *      message id. If two generations race past layer 1 — different instances,
 *      cold cache, Redis down — the second insert violates the unique index and
 *      is swallowed by the runtime rather than posting a second reply.
 *
 * Layer 1 alone would be best-effort: `get`-then-`set` has a window, and
 * RedisCache exposes no atomic set-if-absent. Layer 2 alone would let a retry
 * burn a full model call before discovering the write is a duplicate. Together
 * the common case is cheap and the worst case is still correct.
 */

import { canAccessChatChannel } from '@/lib/chat-access'
import { mentionedUserIds } from '@/lib/chat-mentions'
import { resolveDefaultAgentWithReason } from '@/lib/resolve-default-agent'
import { enqueueJob } from '@/lib/jobs/queue'
import { postAstridModelSetupPrompt } from '@/lib/astrid-agent/model-setup-prompt'
import { ASTRID_EMAIL } from '@/lib/astrid-agent'
import { answersHerQuestion } from '@/lib/astrid-agent/whose-message'
import { recordForOwnComputer } from '@/lib/chat-computer'
import { replyRequestId } from '@/lib/chat-reply-key'
import { getBuiltInAgents, type AIService } from '@/lib/ai/agent-config'
import { getAgentExecutionMode } from '@/lib/ai/agent-execution-mode'
import { broadcastToUsers } from '@/lib/sse-utils'
import { RedisCache } from '@/lib/redis'
import { prisma } from '@/lib/prisma'
import { createLogger } from '@/lib/logger'
import { BRAND } from '@/lib/brand/config'

const log = createLogger('chat.astrid-handoff')

/** How long a handoff claim blocks a repeat for. Long enough to outlive a retry storm. */
const CLAIM_TTL_SECONDS = 600

const claimKey = (messageId: string) => `astrid-handoff:${messageId}`

export { replyRequestId }

export type AstridHandoffResult =
  | { ok: true; dispatched: 'astrid' | 'external-agent' | 'own-computer' | 'messages-service' }
  | { ok: true; dispatched: 'none'; reason: 'duplicate' | 'no-agent' }
  | { ok: false; status: 400 | 403 | 404; error: string }

/** Whether the message @mentions Astrid. */
async function mentionsAstrid(content: string | null | undefined): Promise<boolean> {
  const ids = mentionedUserIds(content)
  if (ids.length === 0) return false
  const found = await prisma.user.findMany({
    where: { id: { in: ids }, email: ASTRID_EMAIL },
    select: { id: true },
  })
  return found.length > 0
}

/**
 * The provider behind a chosen default agent that the server runs, or undefined.
 *
 * Settings → Agents stores the model that powers Astrid as that provider's
 * agent (`claude@`, `openai@`…), so choosing one means "Astrid, on this
 * provider" and not "an outside agent" (ADEV-1290). An agent the person runs on
 * their own computer is not the server's to run, key or no key.
 */
async function serverRunService(userId: string, email: string | undefined): Promise<AIService | undefined> {
  const service = getBuiltInAgents().find(agent => agent.email === email)?.service
  if (!service) return undefined
  return (await getAgentExecutionMode(userId, email)) === 'api' ? service : undefined
}

export async function handOffAstridReply(args: {
  channelId: string
  userId: string
  messageId?: unknown
  content?: unknown
  /** Reply language, from the request's Accept-Language. */
  locale?: string
  /** The time zone the request came from. */
  timeZone?: string
  /** The caller is a person signed in to an app, not a tool holding their token. */
  sentInApp?: boolean
}): Promise<AstridHandoffResult> {
  const { channelId, userId } = args

  if (typeof args.messageId !== 'string' || !args.messageId.trim()) {
    return { ok: false, status: 400, error: 'message_id is required' }
  }
  // Content may be empty in principle, but an empty prompt is not a question
  // worth spending a model call on.
  if (typeof args.content !== 'string' || !args.content.trim()) {
    return { ok: false, status: 400, error: 'content is required' }
  }

  const messageId = args.messageId
  const content = args.content

  if (!(await canAccessChatChannel(channelId, userId))) {
    // 404 rather than 403: a channel the caller cannot see should not be
    // confirmed to exist, matching the rest of the chat surface.
    return { ok: false, status: 404, error: 'Channel not found' }
  }

  // The source message must be real and in THIS channel. Without this a caller
  // could hand off an id from a channel they cannot read and have the reply
  // posted where they can.
  const source = await prisma.chatMessage.findUnique({
    where: { id: messageId },
    select: { id: true, channelId: true, content: true, createdAt: true, replyToId: true },
  })
  if (!source || source.channelId !== channelId) {
    return { ok: false, status: 404, error: 'Message not found in this channel' }
  }

  // "I run it" (ADEV-1284): the sender's own computer answers, so no provider
  // is called, whatever model or default agent is set. The message is normally
  // recorded already, when it was posted; the row is keyed on it either way.
  // A deployment's approved service takes the same place for everyone (ADEV-1377).
  const own = await recordForOwnComputer({ messageId, userId, sentInApp: args.sentInApp === true, forAstrid: true })
  if (own.chosen) {
    return own.recorded
      ? { ok: true, dispatched: own.by === 'service' ? 'messages-service' : 'own-computer' }
      : { ok: true, dispatched: 'none', reason: 'no-agent' }
  }

  // Layer 1 — refuse a retry before spending a model call.
  const existingClaim = await RedisCache.get<string>(claimKey(messageId))
  if (existingClaim) {
    log.info({ messageId }, 'Handoff already claimed; not dispatching again')
    return { ok: true, dispatched: 'none', reason: 'duplicate' }
  }
  await RedisCache.set(claimKey(messageId), userId, CLAIM_TTL_SECONDS)

  // Resolved here rather than in the route: it is a plain lookup with no rule
  // attached, and keeping it out of the route keeps that route free of a direct
  // Prisma import (tests/rules/prisma-in-routes-ratchet.test.ts).
  const sender = await prisma.user.findUnique({
    where: { id: userId },
    select: { name: true },
  })
  const userName = sender?.name || 'Someone'

  const channel = await prisma.chatChannel.findUnique({
    where: { id: channelId },
    select: { listId: true },
  })

  // "@Astrid" asks for Astrid, whoever answers here by default. Following the
  // default instead sent her mention to another agent, or to nobody (ADEV-1283).
  // The default still names the provider she answers on. So does an answer to
  // her own question: nobody else knows what "yes" is about (ADEV-1561).
  const askedFor = (await mentionsAstrid(source.content)) || (await answersHerQuestion(source))
  const resolution = await resolveDefaultAgentWithReason(channel?.listId || null, userId)
  if (!askedFor && resolution.agentId === null) {
    if (resolution.reason === 'none') {
      // No selected agent means nobody to answer. Not an error: the client was
      // right to hand off, there is simply nothing configured.
      return { ok: true, dispatched: 'none', reason: 'no-agent' }
    }
    // An assistant IS selected and cannot run — this device cannot run the
    // on-device model, or the chosen one has no key. That used to be silence;
    // Astrid now says how to fix it (AWTD-1054).
    postAstridModelSetupPrompt({
      channelId,
      reason: resolution.reason,
      locale: args.locale ?? 'en',
      clientRequestId: replyRequestId(messageId),
    }).catch(err => log.error({ err }, `${BRAND.appName} handoff setup prompt failed`))
    return { ok: true, dispatched: 'astrid' }
  }
  const agentId = resolution.agentId

  const agent = agentId
    ? await prisma.user.findUnique({ where: { id: agentId }, select: { email: true } })
    : null
  const service = await serverRunService(userId, agent?.email)
  const answersByDefault = service !== undefined || agent?.email === ASTRID_EMAIL

  if (!agentId || askedFor || answersByDefault) {
    // A durable job (AWTD-1460), not a floating promise: generation takes
    // seconds and the client is waiting only on the handoff being accepted,
    // so the reply starts in after() and, if this function is frozen first,
    // the minute cron finishes it. The dedupe key is a third idempotency
    // layer; the reply's clientRequestId still makes a re-run harmless.
    await enqueueJob(
      'astrid-handoff',
      {
        userMessage: content,
        mentioned: askedFor && !answersByDefault,
        userId,
        userName,
        channelId,
        listId: channel?.listId || null,
        locale: args.locale,
        ...(args.timeZone ? { timeZone: args.timeZone } : {}),
        service,
        replyClientRequestId: replyRequestId(messageId),
      },
      { dedupeKey: `astrid-handoff:${messageId}` },
    )

    return { ok: true, dispatched: 'astrid' }
  }

  // A server-side agent that is not Astrid gets the same chat_mention event it
  // would have received from the legacy auto-response path.
  await broadcastToUsers([agentId], {
    type: 'chat_mention',
    timestamp: new Date().toISOString(),
    data: {
      channelId,
      listId: channel?.listId || null,
      messageId,
      content,
      authorId: userId,
      authorName: userName,
      mentionedAgentId: agentId,
      isDefaultAgent: true,
    },
  })

  return { ok: true, dispatched: 'external-agent' }
}
