import { resolveTaskIdOrIdentifier } from '@/lib/task-identifier'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import {
  claimsOnBehalfOfAgent,
  parseAgentTaskClaimRequest,
  resolveAgentTaskClaimPrincipal,
  type AgentTaskClaimOutcome,
} from '@/lib/agent-task-claim'
import { COMMENT_RENEW_SECONDS, showWorkingOnComment, stopWorkingOnComment } from '@/lib/agent-comment-working'
import { claimAgentTask, resolveDelegatedClaimPrincipal } from '@/services/agent-task-claim.service'
import { recordAgentHeartbeat } from '@/services/agent-presence.service'
import { postClaimOriginComment } from '@/services/agent-claim-origin.service'
import { runtimePrincipalOf } from '@/lib/runtime-binding/task-runtime'
import { runtimeBindingDenialStatus } from '@/lib/runtime-binding/denial-response'

type RouteContext = { params: Promise<{ id: string }> }

/**
 * POST /api/v1/tasks/:id/claim — the agent claim for every board
 * (docs/AGENT_CLAIM_API.md). On by default since AWTD-1688: no env flag, any
 * board, and every claim carries a lease its holder renews with `heartbeat`.
 */
export const POST = withAuth<RouteContext>(
  { scopes: ['tasks:write'], tag: 'v1.tasks.claim' },
  async (request, auth, { params }) => {
    let body
    try {
      body = parseAgentTaskClaimRequest(await request.json())
    } catch {
      return NextResponse.json(
        { error: 'Invalid claim request' },
        { status: 400 },
      )
    }

    // Identifiers are accepted wherever a task id is (AWTD-1016); claim_task says so.
    const { id: rawId } = await params
    const taskId = await resolveTaskIdOrIdentifier(rawId)
    if (!taskId) {
      return NextResponse.json({ outcome: 'not_found', task: null }, { status: 404 })
    }

    // An agent's own credential acts as that agent; a person's (a
    // client-credentials token, AWTD-1688) names the agent it claims for.
    const principal = resolveAgentTaskClaimPrincipal(auth, body.agentMailbox)
      ?? (claimsOnBehalfOfAgent(auth) && body.agentMailbox
        ? await resolveDelegatedClaimPrincipal({ taskId, actorId: auth.userId, agentMailbox: body.agentMailbox })
        : null)
    if (!principal) {
      return NextResponse.json({ outcome: 'forbidden', task: null }, { status: 403 })
    }
    const result = await claimAgentTask({
      taskId,
      userId: auth.userId,
      agentId: principal.agentId,
      agentMailbox: principal.agentMailbox,
      action: body.action,
      agentEmail: principal.agentEmail,
      principal: runtimePrincipalOf(auth),
      leaseSeconds: body.leaseSeconds,
      workerId: body.workerId,
    })
    if (result.outcome === 'claimed' || result.outcome === 'already_yours' || result.outcome === 'renewed') {
      await recordAgentHeartbeat({ agentId: principal.agentId, taskId })
    }
    if (result.outcome === 'claimed') {
      // Which device and session picked it up (ADEV-676). A caller that names no device is
      // labelled by its worker id, the closest thing it sent. Never throws.
      await postClaimOriginComment({ taskId, agentId: principal.agentId, origin: { ...body, device: body.device ?? body.workerId } })
    }
    // The people on the task see it working while a comment waits for it (ADEV-1311).
    // `renewSeconds` asks for the next heartbeat soon enough to keep that on screen.
    let commentWaits = false
    if (result.outcome === 'claimed' || result.outcome === 'already_yours' || result.outcome === 'renewed') {
      commentWaits = await showWorkingOnComment(taskId, principal.agentId)
    } else if (result.outcome === 'released') {
      await stopWorkingOnComment(taskId, principal.agentId)
    }
    return NextResponse.json(commentWaits ? { ...result, renewSeconds: COMMENT_RENEW_SECONDS } : result, {
      status: result.outcome === 'binding_denied' && result.binding
        ? runtimeBindingDenialStatus(result.binding)
        : statusForOutcome(result.outcome),
    })
  },
)

function statusForOutcome(outcome: AgentTaskClaimOutcome): number {
  switch (outcome) {
    case 'claimed':
    case 'already_yours':
    case 'released':
    case 'renewed':
      return 200
    case 'not_found':
      return 404
    case 'forbidden':
      return 403
    case 'conflict':
    case 'not_ready':
      return 409
    case 'binding_denied':
      return 403
  }
}
