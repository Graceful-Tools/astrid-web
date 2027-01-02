/**
 * "I run it" for Messages (ADEV-1284): the sender's own computer answers.
 *
 *   record     when a message is posted, one row keyed on it. The row waits as
 *              long as the computer is off.
 *   check in   the computer says it is on and reads what is pending.
 *   claim      one conditional UPDATE, so of two computers exactly one wins. It
 *              holds a lease, renewed by heartbeat; a crashed computer's lease
 *              runs out and the message can be claimed again.
 *   release    the computer stopped without an answer; the message waits again.
 *   reply      conditional on the claim, and the chat message carries the
 *              reply key, so a retry returns the first answer.
 *
 * ONLY THE SENDER REACHES THEIR COMPUTER. The row's `userId` is the message's
 * author, its author's own choice is what records it, and every read and claim
 * is filtered on it. A message another member (or an agent, or a tool holding
 * the person's token) posts in the same list never makes a row.
 *
 * No Claude login or token passes through here.
 *
 * ONE APPROVED SERVICE CAN STAND IN THE COMPUTER'S PLACE (ADEV-1377), for everyone
 * on a partner's own deployment. The rows, the lease and the one reply are the same.
 * What differs: it reads a message only by claiming it, each change is checked
 * against its approval and audited, and a claim ends for good after ten minutes
 * (lib/messages-service.ts). While one is set, nobody's own computer is asked.
 */

import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { isUniqueConstraintError } from '@/lib/prisma-errors'
import { ensureAgentUser } from '@/lib/ai/ensure-agent-user'
import { ensureAstridAgent } from '@/lib/astrid-agent'
import { spokenAgentName, startTyping, stopTyping } from '@/lib/astrid-agent/typing-indicator'
import { AGENT_MAILBOXES, agentEmail } from '@/lib/brand/agent-emails'
import { canAccessChatChannel, canAccessChatChannels, getChatChannelRecipients } from '@/lib/chat-access'
import type { ComputerHarness } from '@/lib/chat-computer-request'
import { mentionedUserIds } from '@/lib/chat-mentions'
import { MESSAGE_AUTHOR_SELECT, SECURE_FILE_SELECT } from '@/lib/chat-message-page'
import { replyRequestId } from '@/lib/chat-reply-key'
import { createLogger } from '@/lib/logger'
import { claimable, ownComputerAnswers } from '@/lib/messages-choice'
import {
  assertServiceUsable,
  auditServiceRun,
  messagesServiceSeen,
  mintMessageToken,
  SERVICE_CLAIM_MAX_MS,
  type MessagesService,
} from '@/lib/messages-service'
import { messagesServiceBindingId } from '@/lib/messages-service-setting'
import { broadcastToUsers } from '@/lib/sse-utils'
import type { ChatComputerRequestState, ChatComputerStatus } from '@/types/chat'

const log = createLogger('chat.computer')

/** How often the computer is asked to check in, and how long its silence reads as off. */
export const CHECK_IN_SECONDS = 45
export const OFFLINE_AFTER_MS = 2 * 60_000
/** How often a working computer renews its claim, and how long the claim lasts without it. */
export const RENEW_SECONDS = 20
export const CLAIM_LEASE_MS = 60_000
const PENDING_LIMIT = 20
/** A service is always on and answers everyone, so it asks far more often. */
export const SERVICE_CHECK_IN_SECONDS = 5

export function isComputerOnline(lastSeenAt: Date | null | undefined, now: Date): boolean {
  return !!lastSeenAt && now.getTime() - lastSeenAt.getTime() < OFFLINE_AFTER_MS
}

export function requestState(
  request: { leaseExpiresAt: Date | null },
  computerOnline: boolean,
  now: Date,
): ChatComputerRequestState {
  if (request.leaseExpiresAt && request.leaseExpiresAt > now) return 'working'
  return computerOnline ? 'waiting' : 'offline'
}

// ─── Recording ───────────────────────────────────────────────────

export type RecordResult =
  | { chosen: false }
  | { chosen: true; recorded: boolean; handledAgentIds: string[]; by: 'computer' | 'service' }

/**
 * Record a posted message for its sender's computer. `chosen` says the sender
 * runs Messages themselves, so nothing else may answer as Astrid or Claude;
 * `recorded` says this message is one their computer will answer: anything in
 * a personal channel, or a mention of Astrid or Claude in a list. Once the
 * client has asked for Astrid's reply (`forAstrid`, ADEV-1561), a list message
 * without a mention is hers too: the client knows who is there and what she asked.
 *
 * With an approved service (ADEV-1377) `chosen` is true for everyone, even while
 * the service is down, and it answers for the assistant only, not for Claude.
 */
export async function recordForOwnComputer(args: {
  messageId: string
  userId: string
  /** False for a tool acting with the person's token: it may not start a run. */
  sentInApp: boolean
  /** The client called `astrid-response` for this message. */
  forAstrid?: boolean
}): Promise<RecordResult> {
  const { messageId, userId, sentInApp, forAstrid = false } = args
  const forService = messagesServiceBindingId() !== null
  if (!forService && !(await ownComputerAnswers(userId))) return { chosen: false }
  const by = forService ? 'service' : 'computer'

  const message = await prisma.chatMessage.findUnique({
    where: { id: messageId },
    select: { authorId: true, content: true, channelId: true, channel: { select: { virtualKey: true } } },
  })
  // Someone else's message, or an agent signing on the person's account: not them
  // asking. Their choice still stands, so no provider is called for them either.
  if (!message || message.authorId !== userId) return { chosen: true, recorded: false, handledAgentIds: [], by }

  const mentioned = mentionedUserIds(message.content)
  const agents = await prisma.user.findMany({
    where: {
      OR: [
        { email: { in: [agentEmail(AGENT_MAILBOXES.astrid), agentEmail(AGENT_MAILBOXES.claude)] } },
        { id: { in: mentioned }, isAIAgent: true },
      ],
    },
    select: { id: true, email: true },
  })
  // Without her row a personal message would be dropped with nothing said.
  const astrid =
    agents.find(agent => agent.email === agentEmail(AGENT_MAILBOXES.astrid)) ?? (await ensureAstridAgent())
  const claude = agents.find(agent => agent.email === agentEmail(AGENT_MAILBOXES.claude))
  const handledAgentIds = [astrid?.id, forService ? undefined : claude?.id].filter((id): id is string => !!id)

  const mentionedOwn = mentioned.find(id => handledAgentIds.includes(id))
  // Any message in a personal channel, or one the client asked her to answer, is for the
  // assistant, unless it names a different agent.
  const namesAnotherAgent = agents.some(agent => mentioned.includes(agent.id) && !handledAgentIds.includes(agent.id))
  const isHers = (message.channel.virtualKey !== null || forAstrid) && !namesAnotherAgent
  const agentId = mentionedOwn ?? (isHers ? astrid?.id : undefined)
  if (!agentId || !message.content.trim() || !sentInApp) {
    return { chosen: true, recorded: false, handledAgentIds, by }
  }

  const { count } = await prisma.chatComputerRequest.createMany({
    data: [{ messageId, channelId: message.channelId, userId, agentId, forService }],
    skipDuplicates: true,
  })
  if (count > 0) await announce(userId, message.channelId, messageId, 'waiting')
  return { chosen: true, recorded: true, handledAgentIds, by }
}

// ─── What the apps draw ──────────────────────────────────────────

export async function getComputerStatus(userId: string, channelId: string | null): Promise<ChatComputerStatus> {
  const bindingId = messagesServiceBindingId()
  const none = { online: false, lastSeenAt: null, name: null, harness: null }
  if (!bindingId && !(await ownComputerAnswers(userId))) return { enabled: false, computer: none, requests: [] }

  const now = new Date()
  const [computer, service, requests] = await Promise.all([
    bindingId ? null : prisma.chatComputer.findFirst({ where: { userId }, orderBy: { lastSeenAt: 'desc' } }),
    bindingId ? messagesServiceSeen(bindingId) : null,
    prisma.chatComputerRequest.findMany({
      where: { userId, forService: bindingId !== null, answeredAt: null, ...(channelId ? { channelId } : {}) },
      orderBy: { createdAt: 'asc' },
      take: 100,
      include: { agent: { select: { name: true } } },
    }),
  ])
  const online = service
    ? service.usable && isComputerOnline(service.lastSeenAt, now)
    : isComputerOnline(computer?.lastSeenAt, now)
  // A service that is up but has not taken this message in that time is not answering it.
  const reachable = (createdAt: Date) => online && (!service || isComputerOnline(createdAt, now))
  return {
    // The person did not choose a computer of their own, and has none to show here.
    ...(service
      ? { enabled: false, answeredBy: 'service' as const, computer: none }
      : {
          enabled: true,
          computer: {
            online,
            lastSeenAt: computer?.lastSeenAt.toISOString() ?? null,
            name: computer?.name ?? null,
            harness: computer?.harness ?? null,
          },
        }),
    requests: requests.map(request => ({
      messageId: request.messageId,
      channelId: request.channelId,
      state: requestState(request, reachable(request.createdAt), now),
      agentName: spokenAgentName(request.agent.name),
      createdAt: request.createdAt.toISOString(),
    })),
  }
}

// ─── The computer's side ─────────────────────────────────────────

/** What the computer did not say this time stays as it last said it. */
async function markSeen(
  userId: string,
  computerId: string,
  said: { name?: string; harness?: ComputerHarness } = {},
): Promise<void> {
  const seen = {
    lastSeenAt: new Date(),
    ...(said.name ? { name: said.name } : {}),
    ...(said.harness ? { harness: said.harness } : {}),
  }
  await prisma.chatComputer.upsert({
    where: { userId_computerId: { userId, computerId } },
    create: { userId, computerId, ...seen },
    update: seen,
  })
}

export interface PendingMessage {
  messageId: string
  channelId: string
  listId: string | null
  content: string
  createdAt: string
  agent: { id: string; name: string | null; email: string }
}

export async function checkIn(args: {
  userId: string
  computerId: string
  name?: string
  harness?: ComputerHarness
}): Promise<{
  enabled: boolean
  pending: PendingMessage[]
  checkInSeconds: number
  /** Whose messages these are, so the assistant there knows who it is answering (ADEV-1364). */
  person?: { name: string | null }
}> {
  const { userId, computerId, name, harness } = args
  if (!(await ownComputerAnswers(userId))) return { enabled: false, pending: [], checkInSeconds: CHECK_IN_SECONDS }
  await markSeen(userId, computerId, { name, harness })

  const rows = await prisma.chatComputerRequest.findMany({
    where: { userId, forService: false, answeredAt: null, ...claimable(new Date()) },
    orderBy: { createdAt: 'asc' },
    take: PENDING_LIMIT,
    select: {
      messageId: true,
      channelId: true,
      createdAt: true,
      message: { select: { content: true } },
      channel: { select: { listId: true } },
      agent: { select: { id: true, name: true, email: true } },
    },
  })

  // Access is asked again now: the person may have left the list since. Such a row
  // can never be answered, so it goes, or it would hold a place in this page for good.
  const readable = await canAccessChatChannels(rows.map(row => ({ channelId: row.channelId, userId })))
  const unreadable = [...new Set(rows.filter((_, index) => !readable[index]).map(row => row.channelId))]
  if (unreadable.length > 0) {
    await prisma.chatComputerRequest.deleteMany({
      where: { userId, forService: false, answeredAt: null, channelId: { in: unreadable } },
    })
  }

  const person = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } })
  return {
    enabled: true,
    checkInSeconds: CHECK_IN_SECONDS,
    person: { name: person?.name ?? null },
    pending: rows
      .filter((_, index) => readable[index])
      .map(row => ({
        messageId: row.messageId,
        channelId: row.channelId,
        listId: row.channel.listId,
        content: row.message.content,
        createdAt: row.createdAt.toISOString(),
        agent: row.agent,
      })),
  }
}

/**
 * Everyone's messages waiting for the approved service: where they are, not what they
 * say. The words come with the claim, so each one the service reads is on the record.
 */
export async function pendingForService(): Promise<{
  pending: Array<{ messageId: string; channelId: string; listId: string | null; createdAt: string }>
  checkInSeconds: number
}> {
  const rows = await prisma.chatComputerRequest.findMany({
    where: { forService: true, answeredAt: null, ...claimable(new Date()) },
    // One that was tried goes behind those that were not, or a few it cannot answer would block everyone.
    orderBy: [{ claimedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
    take: PENDING_LIMIT,
    select: { messageId: true, channelId: true, userId: true, createdAt: true, channel: { select: { listId: true } } },
  })
  const readable = await canAccessChatChannels(rows)
  const gone = rows.filter((_, index) => !readable[index]).map(row => row.messageId)
  if (gone.length > 0) {
    await prisma.chatComputerRequest.deleteMany({ where: { forService: true, answeredAt: null, messageId: { in: gone } } })
  }
  return {
    checkInSeconds: SERVICE_CHECK_IN_SECONDS,
    pending: rows
      .filter((_, index) => readable[index])
      .map(row => ({
        messageId: row.messageId,
        channelId: row.channelId,
        listId: row.channel.listId,
        createdAt: row.createdAt.toISOString(),
      })),
  }
}

/** The caller: a person's own computer, or the approved service and one of its workers. */
type ComputerAction = { computerId: string; messageId: string } & (
  | { userId: string; service?: undefined }
  | { service: MessagesService; userId?: undefined }
)
type HeldAction = ComputerAction & { claimToken: string }

type Refusal = { ok: false; status: 404 | 409; error: string }
const NOT_FOUND: Refusal = { ok: false, status: 404, error: 'Message not found' }
const LOST: Refusal = { ok: false, status: 409, error: 'Another computer holds this message, or it is answered' }

/**
 * The request this caller may act on, in a channel its sender can still open; null
 * otherwise. A person's computer reaches only their own rows, the service only its own.
 */
async function ownRequest({ userId, service, messageId }: ComputerAction) {
  const request = await prisma.chatComputerRequest.findUnique({
    where: { messageId },
    include: { agent: { select: { name: true } } },
  })
  if (!request || request.forService !== !!service) return null
  if (!service && request.userId !== userId) return null
  return (await canAccessChatChannel(request.channelId, request.userId)) ? request : null
}
type OwnRequest = NonNullable<Awaited<ReturnType<typeof ownRequest>>>

/** The row while this caller holds it. The service's lease must still be running: its token died with it. */
const heldRow = (action: HeldAction, request: OwnRequest): Prisma.ChatComputerRequestWhereInput => ({
  messageId: action.messageId,
  userId: request.userId,
  claimToken: action.claimToken,
  answeredAt: null,
  ...(action.service
    ? { forService: true, serviceBindingId: action.service.bindingId, leaseExpiresAt: { gt: new Date() } }
    : { forService: false }),
})

/**
 * Change the row if `where` still holds. For the service this also locks and checks
 * its approval first, and writes the audit row with the change.
 */
async function changeRow(
  tx: Prisma.TransactionClient,
  action: ComputerAction,
  request: OwnRequest,
  event: 'run-started' | 'run-finished' | 'run-cancelled',
  where: Prisma.ChatComputerRequestWhereInput,
  data: Prisma.ChatComputerRequestUncheckedUpdateManyInput,
): Promise<boolean> {
  const plan = action.service ? await assertServiceUsable(tx, action.service) : null
  const { count } = await tx.chatComputerRequest.updateMany({ where, data })
  if (count > 0 && plan) {
    await auditServiceRun(tx, plan, event, {
      messageId: action.messageId,
      userId: request.userId,
      workerId: action.computerId,
    })
  }
  return count > 0
}

/** What the service is given with a claim: the message, who asked, and a token that acts for them. */
export interface ServiceClaim {
  accessToken: string
  message: { id: string; channelId: string; listId: string | null; content: string; createdAt: string }
  person: { id: string; name: string | null }
  agent: { id: string; name: string | null }
}

/**
 * `harness` is the program a person's computer answers with. The row then belongs to that
 * agent, so "… is working" and the reply name the one that answered (ADEV-1391). The approved
 * service answers as the assistant, whatever it runs.
 */
export async function claimRequest(action: ComputerAction & { harness?: ComputerHarness }): Promise<
  | ({ ok: true; claimToken: string; leaseExpiresAt: string; renewSeconds: number } & Partial<ServiceClaim>)
  | Refusal
> {
  const request = await ownRequest(action)
  // Switched back to "Astrid runs it": nothing new may start on the computer.
  if (!request || (!action.service && !(await ownComputerAnswers(action.userId)))) return NOT_FOUND

  const now = new Date()
  const claimToken = randomUUID()
  const leaseExpiresAt = new Date(now.getTime() + CLAIM_LEASE_MS)
  const minted = action.service ? mintMessageToken() : null
  const answering = !action.service && action.harness ? await ensureAgentUser(agentEmail(action.harness)) : null
  const given = await prisma.$transaction(async tx => {
    const claimed = await changeRow(
      tx,
      action,
      request,
      'run-started',
      { messageId: action.messageId, userId: request.userId, forService: request.forService, answeredAt: null, ...claimable(now) },
      {
        claimToken,
        computerId: action.computerId,
        leaseExpiresAt,
        ...(answering ? { agentId: answering.id } : {}),
        ...(action.service && minted
          ? { serviceBindingId: action.service.bindingId, claimedAt: now, accessTokenHash: minted.hash }
          : {}),
      },
    )
    if (!claimed) return null
    return minted ? serviceClaim(tx, action.messageId, minted.token) : {}
  })
  if (!given) return LOST

  if (!action.service) await markSeen(action.userId, action.computerId, { harness: action.harness })
  await announce(request.userId, request.channelId, action.messageId, 'working')
  await showTyping(answering ? { ...request, agentId: answering.id, agent: answering } : request, true)
  return { ok: true, claimToken,leaseExpiresAt: leaseExpiresAt.toISOString(), renewSeconds: RENEW_SECONDS, ...given }
}

async function serviceClaim(tx: Prisma.TransactionClient, messageId: string, accessToken: string): Promise<ServiceClaim> {
  const row = await tx.chatComputerRequest.findUniqueOrThrow({
    where: { messageId },
    select: {
      channelId: true,
      message: { select: { content: true, createdAt: true } },
      channel: { select: { listId: true } },
      user: { select: { id: true, name: true } },
      agent: { select: { id: true, name: true } },
    },
  })
  return {
    accessToken,
    message: {
      id: messageId,
      channelId: row.channelId,
      listId: row.channel.listId,
      content: row.message.content,
      createdAt: row.message.createdAt.toISOString(),
    },
    person: row.user,
    agent: row.agent,
  }
}

export async function renewClaim(action: HeldAction): Promise<{ ok: true; leaseExpiresAt: string } | Refusal> {
  const request = await ownRequest(action)
  if (!request) return NOT_FOUND
  const end = action.service && request.claimedAt ? request.claimedAt.getTime() + SERVICE_CLAIM_MAX_MS : Infinity
  const leaseExpiresAt = new Date(Math.min(Date.now() + CLAIM_LEASE_MS, end))
  const { count } = await prisma.chatComputerRequest.updateMany({
    where: heldRow(action, request),
    data: { leaseExpiresAt },
  })
  if (count === 0) return LOST
  if (!action.service) await markSeen(action.userId, action.computerId)
  // Sent again on each renewal: apps hide the dots 45 seconds after the last start.
  await showTyping(request, true)
  return { ok: true, leaseExpiresAt: leaseExpiresAt.toISOString() }
}

/** The computer stopped without an answer (an error, or it is shutting down): the message waits again. */
export async function releaseClaim(action: HeldAction): Promise<{ ok: true } | Refusal> {
  const request = await ownRequest(action)
  if (!request) return NOT_FOUND
  const released = await prisma.$transaction(tx =>
    changeRow(tx, action, request, 'run-cancelled', heldRow(action, request), {
      claimToken: null,
      computerId: null,
      leaseExpiresAt: null,
      accessTokenHash: null,
    }),
  )
  if (!released) return LOST
  await showTyping(request, false)
  await announce(request.userId,request.channelId, action.messageId, 'waiting')
  return { ok: true }
}

/**
 * A tool holding the person's token changed a message: the words are no longer
 * the person's, so their computer must not act on them.
 */
export async function withdrawFromComputer(messageId: string): Promise<void> {
  await prisma.chatComputerRequest.deleteMany({ where: { messageId, answeredAt: null } })
}

const REPLY_INCLUDE = {
  author: { select: MESSAGE_AUTHOR_SELECT },
  secureFiles: { select: SECURE_FILE_SELECT },
} as const

type ReplyRow = Prisma.ChatMessageGetPayload<{ include: typeof REPLY_INCLUDE }>

const serialize = (message: ReplyRow) => ({
  ...message,
  createdAt: message.createdAt.toISOString(),
  updatedAt: message.updatedAt.toISOString(),
})

const answeredNow = () => ({ answeredAt: new Date(), leaseExpiresAt: null, accessTokenHash: null })

export async function replyToRequest(
  action: HeldAction & { content: string },
): Promise<{ ok: true; duplicate: boolean; message: ReturnType<typeof serialize> } | Refusal> {
  const request = await ownRequest(action)
  if (!request) return NOT_FOUND
  const { messageId } = action
  const { userId } = request
  const clientRequestId = replyRequestId(messageId)

  let reply: ReplyRow | null
  try {
    reply = await prisma.$transaction(async tx => {
      const held = await changeRow(tx, action, request, 'run-finished', heldRow(action, request), answeredNow())
      if (!held) return null
      return tx.chatMessage.create({
        data: {
          channelId: request.channelId,
          authorId: request.agentId,
          content: action.content.trim(),
          type: 'MARKDOWN',
          clientRequestId,
        },
        include: REPLY_INCLUDE,
      })
    })
  } catch (err) {
    if (!isUniqueConstraintError(err)) throw err
    // Answered already by another path (the server, before the choice changed). Close the row.
    await prisma.chatComputerRequest.updateMany({
      where: { messageId, userId, answeredAt: null },
      data: answeredNow(),
    })
    await showTyping(request, false)
    await announce(userId, request.channelId, messageId, 'answered')
    reply = null
  }

  if (!reply) {
    // A retry by the holder gets the first answer; the service may not read one it did not claim.
    if (action.service && request.claimToken !== action.claimToken) return LOST
    const first = await prisma.chatMessage.findUnique({ where: { clientRequestId }, include: REPLY_INCLUDE })
    if (!first || first.channelId !== request.channelId) return LOST
    return { ok: true, duplicate: true, message: serialize(first) }
  }

  const message = serialize(reply)
  try {
    if (!action.service) await markSeen(userId, action.computerId)
    const recipients = (await getChatChannelRecipients(request.channelId)).filter(id => id !== request.agentId)
    if (recipients.length > 0) {
      await broadcastToUsers(recipients, {
        type: 'chat_message_created',
        timestamp: new Date().toISOString(),
        data: { channelId: request.channelId, message },
      })
    }
  } catch (err) {
    // The reply is saved; a failed broadcast must not make the computer send it again.
    log.error({ err, messageId }, "Could not broadcast a computer's reply")
  }
  await showTyping(request, false)
  await announce(userId, request.channelId, messageId, 'answered')
  return { ok: true, duplicate: false, message }
}

/**
 * The typing events every shipped app already draws, to everyone who will see the
 * answer, as when the server writes it. They say the agent is working, not where.
 */
async function showTyping(
  request: { channelId: string; agentId: string; agent: { name: string | null } },
  working: boolean,
): Promise<void> {
  try {
    const recipients = (await getChatChannelRecipients(request.channelId)).filter(id => id !== request.agentId)
    const scope = { scope: 'channel' as const, scopeId: request.channelId }
    if (working) {
      startTyping({ recipients, agentId: request.agentId, agentName: spokenAgentName(request.agent.name) ?? undefined, scope })
    } else {
      stopTyping({ recipients, agentId: request.agentId, scope })
    }
  } catch (err) {
    log.warn({ err, channelId: request.channelId }, 'Could not send a typing event')
  }
}

/** Tell the sender's own apps and computers. Nobody else learns a computer is involved. */
async function announce(
  userId: string,
  channelId: string,
  messageId: string,
  state: 'waiting' | 'working' | 'answered',
): Promise<void> {
  try {
    await broadcastToUsers([userId], {
      type: 'chat_computer_updated',
      timestamp: new Date().toISOString(),
      data: { channelId, messageId, state },
    })
  } catch (err) {
    log.warn({ err, messageId }, 'Could not announce a computer update')
  }
}
