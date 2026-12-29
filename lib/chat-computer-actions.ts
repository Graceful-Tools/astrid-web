/**
 * One request body to one change of a waiting message, for both callers: the sender's
 * own computer (ADEV-1284) and the approved service (ADEV-1377).
 */

import { claimRequest, releaseClaim, renewClaim, replyToRequest } from '@/lib/chat-computer'
import type { ComputerRequestBody } from '@/lib/chat-computer-request'
import type { MessagesService } from '@/lib/messages-service'

export type ComputerCaller = { userId: string } | { service: MessagesService }

function perform(caller: ComputerCaller, messageId: string, body: ComputerRequestBody) {
  const who = { ...caller, messageId, computerId: body.computerId }
  switch (body.action) {
    case 'claim':
      return claimRequest(body.harness ? { ...who, harness: body.harness } : who)
    case 'heartbeat':
      return renewClaim({ ...who, claimToken: body.claimToken })
    case 'release':
      return releaseClaim({ ...who, claimToken: body.claimToken })
    case 'reply':
      return replyToRequest({ ...who, claimToken: body.claimToken, content: body.content })
  }
}

/** The answer and its status: 201 for a reply posted now, 200 for a retry of one. */
export async function performRequestAction(
  caller: ComputerCaller,
  messageId: string,
  body: ComputerRequestBody,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const result = await perform(caller, messageId, body)
  if (!result.ok) return { status: result.status, body: { error: result.error } }
  const { ok: _ok, ...answer } = result
  return { status: 'duplicate' in answer && !answer.duplicate ? 201 : 200, body: answer }
}
