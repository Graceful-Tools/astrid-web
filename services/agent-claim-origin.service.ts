/**
 * The claim comment (ADEV-676): one comment, authored by the claiming agent, naming the device and
 * session it claimed from. Written directly, like the lease-expiry comment, so it sends no
 * notification and wakes no one. Never throws: a label is never worth failing the claim.
 * The wording is lib/agent-claim-origin.ts.
 *
 * The origin is also stored on the task (ADEV-733), with the comment's id and the claim time, so
 * `working` on the v1 task is read from columns and never parsed out of the comment. Release,
 * lease lapse and escalation clear them (CLAIM_ORIGIN_CLEARED).
 */
import { prisma } from '@/lib/prisma'
import { createLogger } from '@/lib/logger'
import { claimOriginComment, parseClaimLabel, parseSessionUrl, type ClaimOrigin } from '@/lib/agent-claim-origin'

const log = createLogger('agent-claim-origin')

export async function postClaimOriginComment(args: { taskId: string; agentId: string; origin: ClaimOrigin }): Promise<void> {
  try {
    const content = claimOriginComment(args.origin)
    const comment = content
      ? await prisma.comment.create({ data: { taskId: args.taskId, authorId: args.agentId, content }, select: { id: true } })
      : null
    await prisma.task.updateMany({
      where: { id: args.taskId },
      data: {
        claimDevice: parseClaimLabel(args.origin.device),
        claimSession: parseClaimLabel(args.origin.session),
        claimSessionUrl: parseSessionUrl(args.origin.sessionUrl),
        claimCommentId: comment?.id ?? null,
        claimStartedAt: new Date(),
      },
    })
  } catch (error) {
    log.warn({ err: error, taskId: args.taskId }, 'claim origin not written')
  }
}
