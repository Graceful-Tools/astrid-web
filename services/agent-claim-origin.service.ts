/**
 * The claim comment (ADEV-676): one comment, authored by the claiming agent, naming the device and
 * session it claimed from. Written directly, like the lease-expiry comment, so it sends no
 * notification and wakes no one. Never throws: a label is never worth failing the claim.
 * The wording is lib/agent-claim-origin.ts.
 */
import { prisma } from '@/lib/prisma'
import { createLogger } from '@/lib/logger'
import { claimOriginComment, type ClaimOrigin } from '@/lib/agent-claim-origin'

const log = createLogger('agent-claim-origin')

export async function postClaimOriginComment(args: { taskId: string; agentId: string; origin: ClaimOrigin }): Promise<void> {
  const content = claimOriginComment(args.origin)
  if (!content) return
  try {
    await prisma.comment.create({ data: { taskId: args.taskId, authorId: args.agentId, content } })
  } catch (error) {
    log.warn({ err: error, taskId: args.taskId }, 'claim comment not written')
  }
}
