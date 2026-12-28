/**
 * The approved service that answers Messages for a partner's whole organization
 * (ADEV-1377): who it is, whether it may work now, and the token it acts with.
 *
 * The claim, lease and reply are lib/chat-computer.ts, shared with "I run it".
 * Approval, suspension and the audit trail are the runtime binding's
 * (docs/architecture/RUNTIME_BINDING_PARTNER_GUIDE.md §10).
 *
 * THE SERVICE NEVER HAS ACCESS OF ITS OWN. Its login reaches only its own routes.
 * Each claim carries a token for the person who asked, and that token is a column
 * of the claim: it is looked up through the live claim on every request, so a
 * reply, a release, a lapsed lease, a second claim or a suspension ends it at once.
 */

import { randomBytes } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { AuthContext } from '@/lib/api-auth-middleware'
import { ASTRID_EMAIL } from '@/lib/astrid-agent'
import {
  BINDING_SELECT,
  deny,
  evaluateMessagesBinding,
  type RuntimeBindingDenial,
  type RuntimeBindingPlan,
} from '@/lib/ai/runtime-binding-resolver'
import { createLogger } from '@/lib/logger'
import { MESSAGE_TOKEN_PREFIX, MESSAGE_TOKEN_SCOPES, MESSAGES_SERVICE_SCOPE } from '@/lib/messages-service-access'
import { messagesServiceBindingId } from '@/lib/messages-service-setting'
import { hashToken } from '@/lib/oauth/oauth-token-manager'
import { prisma } from '@/lib/prisma'
import { recordRuntimeBindingAudit } from '@/lib/runtime-binding/audit'
import { auditRuntimeBindingDenial } from '@/lib/runtime-binding/task-runtime'

const log = createLogger('messages.service')

/** A claim ends this long after it was made, however often it is renewed, and its token with it. */
export const SERVICE_CLAIM_MAX_MS = 10 * 60_000
const SEEN_WRITE_INTERVAL_MS = 10_000
const DENIAL_AUDIT_INTERVAL_MS = 60_000
let lastAudited: { reason: string; at: number } = { reason: '', at: 0 }

/** The authorized caller of the service routes. */
export interface MessagesService {
  bindingId: string
}

/** A refusal found under the binding's lock, after the caller was let in. */
export class MessagesServiceDeniedError extends Error {
  constructor(readonly denial: RuntimeBindingDenial) {
    super(denial.message)
    this.name = 'MessagesServiceDeniedError'
  }
}

type BindingReader = { runtimeBinding: Pick<Prisma.TransactionClient['runtimeBinding'], 'findUnique'> }

async function evaluate(bindingId: string, db: BindingReader = prisma): Promise<RuntimeBindingPlan | RuntimeBindingDenial> {
  const row = await db.runtimeBinding.findUnique({ where: { id: bindingId }, select: BINDING_SELECT })
  if (!row) return deny(bindingId, '', 'binding-missing')
  const result = evaluateMessagesBinding(row, ASTRID_EMAIL)
  return result.kind === 'denied' ? result : result.plan
}

export const isDenial = <T extends object>(value: T | RuntimeBindingDenial): value is RuntimeBindingDenial =>
  'kind' in value && value.kind === 'denied'

/** Its scopes now, and those of any token it was given earlier that still works or can be refreshed. */
async function reachesMoreThanMessages(client: { id: string; scopes: string[] }): Promise<boolean> {
  if (client.scopes.length !== 1 || client.scopes[0] !== MESSAGES_SERVICE_SCOPE) return true
  const now = new Date()
  const wider = await prisma.oAuthToken.findFirst({
    where: {
      clientId: client.id,
      revokedAt: null,
      OR: [{ expiresAt: { gt: now } }, { refreshExpiresAt: { gt: now } }],
      NOT: { scopes: { equals: [MESSAGES_SERVICE_SCOPE] } },
    },
    select: { id: true },
  })
  return wider !== null
}

/**
 * Is this caller the approved service, now? Null when no service is set here.
 * The OAuth client must be the one the binding names and hold the one scope: a
 * wider client would give the service its owner's own lists.
 */
export async function authorizeMessagesService(
  auth: Pick<AuthContext, 'source' | 'clientId' | 'userId'>,
): Promise<MessagesService | RuntimeBindingDenial | null> {
  const bindingId = messagesServiceBindingId()
  // A person's session or an access token is not a service: to them there is nothing here.
  if (!bindingId || auth.source !== 'oauth' || !auth.clientId) return null

  const [client, binding] = await Promise.all([
    prisma.oAuthClient.findUnique({
      where: { id: auth.clientId },
      select: { id: true, clientId: true, scopes: true, isActive: true },
    }),
    prisma.runtimeBinding.findUnique({ where: { id: bindingId }, select: { runtimeSubjectId: true } }),
  ])
  if (!client?.isActive || ![client.clientId, client.id].includes(binding?.runtimeSubjectId ?? '')) {
    // Anyone can register a client, so a stranger's calls go to the log and not to the audit trail.
    log.warn({ bindingId, clientId: auth.clientId }, 'refused a client the Messages binding does not name')
    return deny(bindingId, '', 'principal-not-runtime')
  }

  const plan = await evaluate(bindingId)
  const denial = isDenial(plan)
    ? plan
    : (await reachesMoreThanMessages(client))
      ? deny(bindingId, '', 'service-client-too-broad')
      : null
  const now = new Date()
  if (denial) {
    // A suspended service keeps asking every few seconds: one row a minute says so.
    if (denial.reason !== lastAudited.reason || now.getTime() - lastAudited.at >= DENIAL_AUDIT_INTERVAL_MS) {
      lastAudited = { reason: denial.reason, at: now.getTime() }
      await auditRuntimeBindingDenial(denial, {
        eventType: 'claim-denied',
        operation: 'messages-service',
        actorUserId: auth.userId,
        principal: auth.clientId,
      })
    }
    return denial
  }

  await prisma.runtimeBinding.updateMany({
    where: {
      id: bindingId,
      OR: [{ messagesSeenAt: null }, { messagesSeenAt: { lt: new Date(now.getTime() - SEEN_WRITE_INTERVAL_MS) } }],
    },
    data: { messagesSeenAt: now },
  })
  return { bindingId }
}

/** What a status line needs: may the service work, and when did it last call? */
export async function messagesServiceSeen(bindingId: string): Promise<{ usable: boolean; lastSeenAt: Date | null }> {
  const [plan, row] = await Promise.all([
    evaluate(bindingId),
    prisma.runtimeBinding.findUnique({ where: { id: bindingId }, select: { messagesSeenAt: true } }),
  ])
  return { usable: !isDenial(plan), lastSeenAt: row?.messagesSeenAt ?? null }
}

/**
 * Hold the binding steady for the rest of this transaction and check it again.
 * FOR SHARE lets claims run side by side but makes a suspension wait for them, and
 * makes a claim that arrives after the suspension read it.
 */
export async function assertServiceUsable(tx: Prisma.TransactionClient, service: MessagesService): Promise<RuntimeBindingPlan> {
  await tx.$queryRaw`SELECT "id" FROM "RuntimeBinding" WHERE "id" = ${service.bindingId} FOR SHARE`
  const plan = await evaluate(service.bindingId, tx)
  if (isDenial(plan)) throw new MessagesServiceDeniedError(plan)
  return plan
}

/** Who was answered, never what was said. Written with the change it describes, or neither is. */
export async function auditServiceRun(
  tx: Prisma.TransactionClient,
  plan: RuntimeBindingPlan,
  eventType: 'run-started' | 'run-finished' | 'run-cancelled',
  run: { messageId: string; userId: string; workerId: string },
): Promise<void> {
  await recordRuntimeBindingAudit(tx, {
    bindingId: plan.bindingId,
    bindingRevision: plan.revision,
    eventType,
    actorPrincipal: plan.agentMailbox,
    correlationId: run.messageId,
    details: {
      operation: 'messages',
      messageId: run.messageId,
      onBehalfOfUserId: run.userId,
      workerId: run.workerId,
      runtimeSubjectId: plan.runtimeSubjectId,
    },
  })
}

export function mintMessageToken(): { token: string; hash: string } {
  const token = `${MESSAGE_TOKEN_PREFIX}${randomBytes(32).toString('hex')}`
  return { token, hash: hashToken(token) }
}

const PERSON = { id: true, email: true, name: true, isAIAgent: true } as const

/** The person a message token acts for, while its claim is live and its service is approved. */
export async function authenticateMessageToken(token: string): Promise<{ auth: AuthContext; channelId: string } | null> {
  const bindingId = messagesServiceBindingId()
  if (!bindingId) return null
  const request = await prisma.chatComputerRequest.findFirst({
    where: {
      accessTokenHash: hashToken(token),
      forService: true,
      serviceBindingId: bindingId,
      answeredAt: null,
      leaseExpiresAt: { gt: new Date() },
    },
    select: { channelId: true, user: { select: PERSON }, agent: { select: PERSON } },
  })
  if (!request) return null
  const plan = await evaluate(bindingId)
  if (isDenial(plan)) {
    log.info({ bindingId, reason: plan.reason }, 'message token refused: the service may not work now')
    return null
  }
  return {
    channelId: request.channelId,
    auth: {
      userId: request.user.id,
      source: 'oauth',
      scopes: [...MESSAGE_TOKEN_SCOPES],
      actsForMessage: true,
      isAIAgent: request.user.isAIAgent,
      user: request.user,
      // What it writes is signed by the assistant, not by the person.
      agentUser: request.agent,
    },
  }
}
